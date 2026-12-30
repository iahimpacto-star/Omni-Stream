-- ============================================================================
-- OmniStream — Supabase Schema (Auth + E2EE Sync + Hardened TV QR Pairing)
-- Ejecutar en Supabase SQL Editor (Dashboard -> SQL Editor -> New Query)
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Tabla de sesiones de emparejamiento QR / 6 dígitos para Google TV
--    RLS habilitado con CERO políticas para anon/authenticated:
--    SOLO accesible desde Edge Functions con service_role.
-- ----------------------------------------------------------------------------
create table if not exists public.device_pairing_sessions (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$'),
  session_secret_hash text not null check (length(session_secret_hash) = 64),
  tv_public_key_jwk jsonb not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'consumed', 'expired')),
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 10),
  encrypted_auth_payload text,
  encrypted_sync_payload text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '5 minutes')
);

-- Código único mientras la sesión esté activa (pending o approved)
create unique index if not exists idx_pairing_active_code
  on public.device_pairing_sessions (code)
  where status in ('pending', 'approved');

create index if not exists idx_pairing_expires_at
  on public.device_pairing_sessions (expires_at);

-- Activar RLS sin ninguna política para anon ni authenticated
alter table public.device_pairing_sessions enable row level security;

-- Revocar explícitamente permisos directos a roles públicos/cliente
revoke all on table public.device_pairing_sessions from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Tabla de estado cifrado de extremo a extremo (Zero-Knowledge E2EE)
--    Cada usuario solo puede leer/escribir su propia fila (auth.uid() = user_id)
--    Payload limitado a <= 2 MB para proteger cuota gratuita.
-- ----------------------------------------------------------------------------
create table if not exists public.user_encrypted_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  version integer not null default 1 check (version >= 1),
  salt text not null check (length(salt) between 16 and 128),
  iv text not null check (length(iv) between 12 and 64),
  ciphertext text not null,
  device_id text not null check (length(device_id) between 4 and 128),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint user_encrypted_state_max_2mb
    check (octet_length(ciphertext) <= 2097152)
);

alter table public.user_encrypted_state enable row level security;

drop policy if exists "e2ee_select_own" on public.user_encrypted_state;
create policy "e2ee_select_own"
  on public.user_encrypted_state
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "e2ee_insert_own" on public.user_encrypted_state;
create policy "e2ee_insert_own"
  on public.user_encrypted_state
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "e2ee_update_own" on public.user_encrypted_state;
create policy "e2ee_update_own"
  on public.user_encrypted_state
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "e2ee_delete_own" on public.user_encrypted_state;
create policy "e2ee_delete_own"
  on public.user_encrypted_state
  for delete
  to authenticated
  using (auth.uid() = user_id);

-- Trigger para mantener updated_at actualizado automáticamente
create or replace function public.set_updated_at_timestamp()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_user_encrypted_state_updated_at on public.user_encrypted_state;
create trigger trg_user_encrypted_state_updated_at
  before update on public.user_encrypted_state
  for each row
  execute function public.set_updated_at_timestamp();

-- Función opcional de limpieza de sesiones expiradas/consumidas (ejecutable por cron o manualmente)
create or replace function public.cleanup_expired_pairing_sessions()
returns integer
language plpgsql
security definer
as $$
declare
  deleted_count integer;
begin
  delete from public.device_pairing_sessions
  where expires_at < now() - interval '15 minutes'
     or (status in ('consumed', 'expired') and created_at < now() - interval '15 minutes');
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.cleanup_expired_pairing_sessions() from anon, authenticated;
