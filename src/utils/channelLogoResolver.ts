/**
 * TiviMate-style automatic TV channel logo resolver.
 *
 * Builds an ordered list of image URL candidates for any Live TV channel:
 *  1. The playlist's provided `tvg-logo` (if it looks like a valid HTTP(S) image URL).
 *  2. Verified open-source broadcast channel logos (tv-logo/tv-logos CDN) matched by
 *     normalized Spanish TDT, Movistar Plus+, DAZN, Eurosport, Cinema, Series, Docs,
 *     Kids, Regional, and International channel names.
 *  3. Authentic brand color + emblem wordmark fallback when offline or unknown.
 */

const TV_LOGOS_CDN = 'https://raw.githubusercontent.com/tv-logo/tv-logos/main/countries';

export interface ChannelBrandMeta {
  /** Relative path(s) under tv-logo/tv-logos/countries/ */
  logoPaths: string[];
  /** Brand surface tint hex */
  bg: string;
  /** Brand accent hex */
  accent: string;
  /** Crisp short broadcast emblem label (e.g. "cuatro", "La 1", "A3", "M+") */
  label: string;
}

interface ChannelMatcherEntry {
  patterns: RegExp[];
  meta: ChannelBrandMeta;
}

const CHANNEL_CATALOG: ChannelMatcherEntry[] = [
  // ======================== ESPAÑA · TDT GENERALISTA ========================
  {
    patterns: [/^la\s*1\b/, /^tve\s*1\b/, /^rtve\s*la\s*1\b/],
    meta: {
      logoPaths: ['spain/la-1-es.png'],
      bg: '#0B3D91',
      accent: '#38BDF8',
      label: 'La 1',
    },
  },
  {
    patterns: [/^la\s*2\b/, /^tve\s*2\b/, /^rtve\s*la\s*2\b/],
    meta: {
      logoPaths: ['spain/la-2-es.png'],
      bg: '#006E8A',
      accent: '#22D3EE',
      label: 'La 2',
    },
  },
  {
    patterns: [/^antena\s*3\b/, /^a3\b/],
    meta: {
      logoPaths: ['spain/antena-3-es.png'],
      bg: '#C2410C',
      accent: '#FB923C',
      label: 'A3',
    },
  },
  {
    patterns: [/^cuatro\b/, /^canal\s*cuatro\b/, /^4\s*cuatro\b/],
    meta: {
      logoPaths: ['spain/cuatro-es.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'cuatro',
    },
  },
  {
    patterns: [/^telecinco\b/, /^tele\s*5\b/, /^t5\b/],
    meta: {
      logoPaths: ['spain/telecinco-es.png'],
      bg: '#1D4ED8',
      accent: '#60A5FA',
      label: 'tele5',
    },
  },
  {
    patterns: [/^la\s*sexta\b/, /^lasexta\b/],
    meta: {
      logoPaths: ['spain/la-sexta-es.png'],
      bg: '#15803D',
      accent: '#4ADE80',
      label: 'laSexta',
    },
  },
  {
    patterns: [/^neox\b/],
    meta: {
      logoPaths: ['spain/neox-es.png'],
      bg: '#B45309',
      accent: '#FBBF24',
      label: 'neox',
    },
  },
  {
    patterns: [/^nova\b/],
    meta: {
      logoPaths: ['spain/nova-es.png'],
      bg: '#9D174D',
      accent: '#F472B6',
      label: 'nova',
    },
  },
  {
    patterns: [/^mega\b/],
    meta: {
      logoPaths: ['spain/mega-es.png'],
      bg: '#7C2D12',
      accent: '#FB923C',
      label: 'MEGA',
    },
  },
  {
    patterns: [/^atreseries\b/, /^a3s\b/],
    meta: {
      logoPaths: ['spain/atreseries-es.png'],
      bg: '#1E3A8A',
      accent: '#60A5FA',
      label: 'A3S',
    },
  },
  {
    patterns: [/^fdf\b/, /^factoria\s*de\s*ficcion\b/],
    meta: {
      logoPaths: ['spain/fdf-es.png'],
      bg: '#1E40AF',
      accent: '#93C5FD',
      label: 'FDF',
    },
  },
  {
    patterns: [/^divinity\b/],
    meta: {
      logoPaths: ['spain/divinity-es.png'],
      bg: '#BE185D',
      accent: '#F472B6',
      label: 'divinity',
    },
  },
  {
    patterns: [/^energy\b/],
    meta: {
      logoPaths: ['spain/energy-es.png'],
      bg: '#111827',
      accent: '#FACC15',
      label: 'ENERGY',
    },
  },
  {
    patterns: [/^be\s*mad\b/, /^bemad\b/],
    meta: {
      logoPaths: ['spain/be-mad-es.png'],
      bg: '#0E7490',
      accent: '#22D3EE',
      label: 'BeMad',
    },
  },
  {
    patterns: [/^boing\b/],
    meta: {
      logoPaths: ['spain/boing-es.png'],
      bg: '#0369A1',
      accent: '#38BDF8',
      label: 'boing',
    },
  },
  {
    patterns: [/^clan\b/],
    meta: {
      logoPaths: ['spain/clan-es.png'],
      bg: '#7E22CE',
      accent: '#C084FC',
      label: 'CLAN',
    },
  },
  {
    patterns: [/^24\s*h\b/, /^canal\s*24\s*h/, /^tve\s*24\s*h/],
    meta: {
      logoPaths: ['spain/24-horas-es.png'],
      bg: '#991B1B',
      accent: '#F87171',
      label: '24h',
    },
  },
  {
    patterns: [/^teledeporte\b/, /^tdp\b/],
    meta: {
      logoPaths: ['spain/teledeporte-es.png'],
      bg: '#C2410C',
      accent: '#FB923C',
      label: 'tdp',
    },
  },
  {
    patterns: [/^dmax\b/],
    meta: {
      logoPaths: ['spain/dmax-es.png', 'international/dmax-int.png'],
      bg: '#1E3A8A',
      accent: '#60A5FA',
      label: 'DMAX',
    },
  },
  {
    patterns: [/^dkiss\b/],
    meta: {
      logoPaths: ['spain/dkiss-es.png'],
      bg: '#A21CAF',
      accent: '#E879F9',
      label: 'DKISS',
    },
  },
  {
    patterns: [/^trece\b/, /^13\s*tv\b/],
    meta: {
      logoPaths: ['spain/trece-es.png'],
      bg: '#1D4ED8',
      accent: '#93C5FD',
      label: 'TRECE',
    },
  },
  {
    patterns: [/^ten\b/],
    meta: {
      logoPaths: ['spain/ten-es.png'],
      bg: '#4C1D95',
      accent: '#A78BFA',
      label: 'TEN',
    },
  },
  {
    patterns: [/^paramount\b/],
    meta: {
      logoPaths: ['spain/paramount-network-es.png', 'international/paramount-network-int.png'],
      bg: '#1E3A8A',
      accent: '#60A5FA',
      label: 'Paramount',
    },
  },
  {
    patterns: [/^gol\s*play\b/, /^gol\s*tv\b/, /^gol\b/],
    meta: {
      logoPaths: ['spain/gol-play-es.png'],
      bg: '#15803D',
      accent: '#4ADE80',
      label: 'GOL',
    },
  },
  {
    patterns: [/^real\s*madrid\s*tv\b/, /^rmtv\b/],
    meta: {
      logoPaths: ['spain/real-madrid-tv-es.png'],
      bg: '#1E293B',
      accent: '#FACC15',
      label: 'RMTV',
    },
  },
  {
    patterns: [/^squirrel\b/],
    meta: {
      logoPaths: ['spain/squirrel-es.png'],
      bg: '#0F766E',
      accent: '#2DD4BF',
      label: 'Squirrel',
    },
  },

  // ======================== MOVISTAR PLUS+ ========================
  {
    patterns: [/\blaliga\b.*\b(movistar|m\+)\b/, /\b(movistar|m\+)\b.*\blaliga\b/, /^m\+\s*laliga/, /^laliga\s*tv\s*por\s*m/],
    meta: {
      logoPaths: ['spain/movistar-laliga-es.png', 'spain/laliga-tv-por-m-plus-es.png'],
      bg: '#005691',
      accent: '#38BDF8',
      label: 'M+ LaLiga',
    },
  },
  {
    patterns: [/\b(liga\s*de\s*campeones|champions)\b/],
    meta: {
      logoPaths: ['spain/movistar-liga-de-campeones-es.png'],
      bg: '#0B2D71',
      accent: '#38BDF8',
      label: 'M+ UCL',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*vamos\b/, /^vamos\b/],
    meta: {
      logoPaths: ['spain/vamos-por-m-plus-es.png', 'spain/movistar-vamos-es.png'],
      bg: '#0068A8',
      accent: '#38BDF8',
      label: '#Vamos',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*deportes\b/],
    meta: {
      logoPaths: ['spain/movistar-deportes-es.png'],
      bg: '#0369A1',
      accent: '#38BDF8',
      label: 'M+ Dep',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*golf\b/],
    meta: {
      logoPaths: ['spain/movistar-golf-es.png'],
      bg: '#166534',
      accent: '#4ADE80',
      label: 'M+ Golf',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*(estrenos|cine)\b/],
    meta: {
      logoPaths: ['spain/movistar-estrenos-es.png', 'spain/movistar-cine-espanol-es.png'],
      bg: '#1E293B',
      accent: '#38BDF8',
      label: 'M+ Cine',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*accion\b/],
    meta: {
      logoPaths: ['spain/movistar-accion-es.png'],
      bg: '#991B1B',
      accent: '#F87171',
      label: 'M+ Acción',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*comedia\b/],
    meta: {
      logoPaths: ['spain/movistar-comedia-es.png'],
      bg: '#B45309',
      accent: '#FBBF24',
      label: 'M+ Com',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*drama\b/],
    meta: {
      logoPaths: ['spain/movistar-drama-es.png'],
      bg: '#6D28D9',
      accent: '#A78BFA',
      label: 'M+ Drama',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*clasicos\b/],
    meta: {
      logoPaths: ['spain/movistar-clasicos-es.png'],
      bg: '#475569',
      accent: '#CBD5E1',
      label: 'M+ Clás',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*series\b/],
    meta: {
      logoPaths: ['spain/movistar-series-es.png'],
      bg: '#4338CA',
      accent: '#818CF8',
      label: 'M+ Series',
    },
  },
  {
    patterns: [/\b(movistar|m\+)\s*documentales\b/],
    meta: {
      logoPaths: ['spain/movistar-documentales-es.png'],
      bg: '#0F766E',
      accent: '#2DD4BF',
      label: 'M+ Docs',
    },
  },
  {
    patterns: [/\bmovistar\s*plus\b/, /^m\+\s*plus\b/, /^m\+\b/, /^#0\b/, /^cero\b/],
    meta: {
      logoPaths: ['spain/movistar-plus-es.png'],
      bg: '#00629B',
      accent: '#0099FF',
      label: 'M+',
    },
  },

  // ======================== DEPORTES (DAZN / EUROSPORT / LALIGA) ========================
  {
    patterns: [/\bdazn\s*f1\b/, /\bformula\s*1\b.*\bdazn\b/],
    meta: {
      logoPaths: ['spain/dazn-f1-es.png', 'international/dazn-int.png'],
      bg: '#111827',
      accent: '#E11D48',
      label: 'DAZN F1',
    },
  },
  {
    patterns: [/\bdazn\s*laliga\b/],
    meta: {
      logoPaths: ['spain/dazn-laliga-es.png', 'international/dazn-int.png'],
      bg: '#111827',
      accent: '#A3E635',
      label: 'DAZN LL',
    },
  },
  {
    patterns: [/\bdazn\s*1\b/],
    meta: {
      logoPaths: ['spain/dazn-1-es.png', 'international/dazn-int.png'],
      bg: '#111827',
      accent: '#A3E635',
      label: 'DAZN 1',
    },
  },
  {
    patterns: [/\bdazn\s*2\b/],
    meta: {
      logoPaths: ['spain/dazn-2-es.png', 'international/dazn-int.png'],
      bg: '#111827',
      accent: '#A3E635',
      label: 'DAZN 2',
    },
  },
  {
    patterns: [/\bdazn\b/],
    meta: {
      logoPaths: ['international/dazn-int.png'],
      bg: '#111827',
      accent: '#A3E635',
      label: 'DAZN',
    },
  },
  {
    patterns: [/\beurosport\s*1\b/],
    meta: {
      logoPaths: ['international/eurosport-1-int.png'],
      bg: '#1E3A8A',
      accent: '#F43F5E',
      label: 'EURO 1',
    },
  },
  {
    patterns: [/\beurosport\s*2\b/],
    meta: {
      logoPaths: ['international/eurosport-2-int.png'],
      bg: '#1E3A8A',
      accent: '#38BDF8',
      label: 'EURO 2',
    },
  },
  {
    patterns: [/\beurosport\b/],
    meta: {
      logoPaths: ['international/eurosport-1-int.png'],
      bg: '#1E3A8A',
      accent: '#60A5FA',
      label: 'EURO',
    },
  },
  {
    patterns: [/\blaliga\s*hypermotion\b/],
    meta: {
      logoPaths: ['spain/laliga-tv-hypermotion-es.png'],
      bg: '#991B1B',
      accent: '#FB7185',
      label: 'LaLiga2',
    },
  },

  // ======================== CINE, SERIES Y ENTRETENIMIENTO ========================
  {
    patterns: [/\baxn\s*movies\b/, /\baxn\s*white\b/],
    meta: {
      logoPaths: ['spain/axn-movies-es.png', 'spain/axn-es.png'],
      bg: '#7F1D1D',
      accent: '#F87171',
      label: 'AXN M',
    },
  },
  {
    patterns: [/\baxn\b/],
    meta: {
      logoPaths: ['spain/axn-es.png', 'international/axn-int.png'],
      bg: '#991B1B',
      accent: '#EF4444',
      label: 'AXN',
    },
  },
  {
    patterns: [/\bwarner\s*tv\b/, /\btnt\b/],
    meta: {
      logoPaths: ['spain/warner-tv-es.png'],
      bg: '#1D4ED8',
      accent: '#60A5FA',
      label: 'Warner',
    },
  },
  {
    patterns: [/\bcalle\s*13\b/],
    meta: {
      logoPaths: ['spain/calle-13-es.png'],
      bg: '#991B1B',
      accent: '#F87171',
      label: 'Calle13',
    },
  },
  {
    patterns: [/\bsyfy\b/],
    meta: {
      logoPaths: ['spain/syfy-es.png', 'international/syfy-int.png'],
      bg: '#4C1D95',
      accent: '#C084FC',
      label: 'SYFY',
    },
  },
  {
    patterns: [/\bstar\s*channel\b/, /\bfox\b/],
    meta: {
      logoPaths: ['spain/star-channel-es.png', 'spain/fox-es.png'],
      bg: '#B45309',
      accent: '#FBBF24',
      label: 'STAR',
    },
  },
  {
    patterns: [/\bcomedy\s*central\b/],
    meta: {
      logoPaths: ['spain/comedy-central-es.png', 'international/comedy-central-int.png'],
      bg: '#111827',
      accent: '#FACC15',
      label: 'COMEDY',
    },
  },
  {
    patterns: [/\bcosmo\b/],
    meta: {
      logoPaths: ['spain/cosmo-es.png'],
      bg: '#BE185D',
      accent: '#F472B6',
      label: 'COSMO',
    },
  },
  {
    patterns: [/\bamc\b/],
    meta: {
      logoPaths: ['spain/amc-es.png', 'international/amc-int.png'],
      bg: '#1F2937',
      accent: '#F59E0B',
      label: 'AMC',
    },
  },
  {
    patterns: [/\bhollywood\b/, /\bcanal\s*hollywood\b/],
    meta: {
      logoPaths: ['spain/canal-hollywood-es.png'],
      bg: '#7C2D12',
      accent: '#FBBF24',
      label: 'Hollywood',
    },
  },
  {
    patterns: [/\btcm\b/],
    meta: {
      logoPaths: ['spain/tcm-es.png', 'international/tcm-int.png'],
      bg: '#111827',
      accent: '#E2E8F0',
      label: 'TCM',
    },
  },
  {
    patterns: [/\bsundance\b/],
    meta: {
      logoPaths: ['spain/sundance-tv-es.png'],
      bg: '#0F172A',
      accent: '#38BDF8',
      label: 'Sundance',
    },
  },
  {
    patterns: [/\bsomos\b/],
    meta: {
      logoPaths: ['spain/somos-es.png'],
      bg: '#991B1B',
      accent: '#FCA5A5',
      label: 'SOMOS',
    },
  },
  {
    patterns: [/\bdark\b/],
    meta: {
      logoPaths: ['spain/dark-es.png'],
      bg: '#18181B',
      accent: '#EF4444',
      label: 'DARK',
    },
  },
  {
    patterns: [/\bxtrm\b/],
    meta: {
      logoPaths: ['spain/xtrm-es.png'],
      bg: '#7F1D1D',
      accent: '#FB923C',
      label: 'XTRM',
    },
  },
  {
    patterns: [/\bmtv\b/],
    meta: {
      logoPaths: ['spain/mtv-es.png', 'international/mtv-int.png'],
      bg: '#3B0764',
      accent: '#FACC15',
      label: 'MTV',
    },
  },

  // ======================== DOCUMENTALES E INFANTIL ========================
  {
    patterns: [/\bnat\s*geo\s*wild\b/, /\bnational\s*geographic\s*wild\b/],
    meta: {
      logoPaths: ['spain/national-geographic-wild-es.png', 'international/national-geographic-wild-int.png'],
      bg: '#713F12',
      accent: '#FACC15',
      label: 'NG Wild',
    },
  },
  {
    patterns: [/\bnational\s*geographic\b/, /\bnat\s*geo\b/],
    meta: {
      logoPaths: ['spain/national-geographic-es.png', 'international/national-geographic-int.png'],
      bg: '#854D0E',
      accent: '#FACC15',
      label: 'NatGeo',
    },
  },
  {
    patterns: [/\bdiscovery\b/],
    meta: {
      logoPaths: ['spain/discovery-channel-es.png', 'international/discovery-channel-int.png'],
      bg: '#1E3A8A',
      accent: '#38BDF8',
      label: 'Discovery',
    },
  },
  {
    patterns: [/\bhistoria\b/, /\bhistory\b/],
    meta: {
      logoPaths: ['spain/historia-es.png', 'international/history-int.png'],
      bg: '#78350F',
      accent: '#F59E0B',
      label: 'HISTORIA',
    },
  },
  {
    patterns: [/\bodisea\b/],
    meta: {
      logoPaths: ['spain/odisea-es.png'],
      bg: '#0E7490',
      accent: '#22D3EE',
      label: 'ODISEA',
    },
  },
  {
    patterns: [/\bcanal\s*cocina\b/],
    meta: {
      logoPaths: ['spain/canal-cocina-es.png'],
      bg: '#B91C1C',
      accent: '#FDE047',
      label: 'Cocina',
    },
  },
  {
    patterns: [/\bdecasa\b/],
    meta: {
      logoPaths: ['spain/canal-decasa-es.png'],
      bg: '#0F766E',
      accent: '#5EEAD4',
      label: 'Decasa',
    },
  },
  {
    patterns: [/\bdisney\s*junior\b/],
    meta: {
      logoPaths: ['spain/disney-junior-es.png', 'international/disney-junior-int.png'],
      bg: '#BE185D',
      accent: '#FBBF24',
      label: 'Disney Jr',
    },
  },
  {
    patterns: [/\bdisney\s*channel\b/, /\bdisney\b/],
    meta: {
      logoPaths: ['spain/disney-channel-es.png', 'international/disney-channel-int.png'],
      bg: '#1D4ED8',
      accent: '#38BDF8',
      label: 'Disney',
    },
  },
  {
    patterns: [/\bnick\s*jr\b/],
    meta: {
      logoPaths: ['spain/nick-jr-es.png', 'international/nick-jr-int.png'],
      bg: '#C2410C',
      accent: '#38BDF8',
      label: 'Nick Jr',
    },
  },
  {
    patterns: [/\bnickelodeon\b/, /\bnick\b/],
    meta: {
      logoPaths: ['spain/nickelodeon-es.png', 'international/nickelodeon-int.png'],
      bg: '#C2410C',
      accent: '#FB923C',
      label: 'Nick',
    },
  },
  {
    patterns: [/\bcanal\s*panda\b/, /\benfamilia\b/],
    meta: {
      logoPaths: ['spain/enfamilia-es.png'],
      bg: '#15803D',
      accent: '#86EFAC',
      label: 'Enfamilia',
    },
  },
  {
    patterns: [/\bbaby\s*tv\b/],
    meta: {
      logoPaths: ['international/baby-tv-int.png'],
      bg: '#0284C7',
      accent: '#FDE047',
      label: 'BabyTV',
    },
  },

  // ======================== AUTONÓMICAS ESPAÑA ========================
  {
    patterns: [/^tv3\b/],
    meta: {
      logoPaths: ['spain/tv3-es.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'TV3',
    },
  },
  {
    patterns: [/\bcanal\s*sur\b/],
    meta: {
      logoPaths: ['spain/canal-sur-es.png'],
      bg: '#15803D',
      accent: '#4ADE80',
      label: 'Canal Sur',
    },
  },
  {
    patterns: [/\btelemadrid\b/],
    meta: {
      logoPaths: ['spain/telemadrid-es.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'Telemadrid',
    },
  },
  {
    patterns: [/\betb\s*1\b/],
    meta: {
      logoPaths: ['spain/etb-1-es.png'],
      bg: '#15803D',
      accent: '#4ADE80',
      label: 'ETB 1',
    },
  },
  {
    patterns: [/\betb\s*2\b/],
    meta: {
      logoPaths: ['spain/etb-2-es.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'ETB 2',
    },
  },
  {
    patterns: [/\btvg\b/, /\btelevision\s*de\s*galicia\b/],
    meta: {
      logoPaths: ['spain/tvg-es.png'],
      bg: '#0284C7',
      accent: '#38BDF8',
      label: 'TVG',
    },
  },
  {
    patterns: [/\ba\s*punt\b/],
    meta: {
      logoPaths: ['spain/a-punt-es.png'],
      bg: '#1E293B',
      accent: '#F59E0B',
      label: 'À Punt',
    },
  },
  {
    patterns: [/\baragon\s*tv\b/],
    meta: {
      logoPaths: ['spain/aragon-tv-es.png'],
      bg: '#B45309',
      accent: '#FBBF24',
      label: 'Aragón',
    },
  },

  // ======================== INTERNACIONALES ========================
  {
    patterns: [/\bbbc\s*(world|news)\b/],
    meta: {
      logoPaths: ['united-kingdom/bbc-news-uk.png'],
      bg: '#991B1B',
      accent: '#F87171',
      label: 'BBC',
    },
  },
  {
    patterns: [/\bcnn\b/],
    meta: {
      logoPaths: ['united-states/cnn-us.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'CNN',
    },
  },
  {
    patterns: [/\beuronews\b/],
    meta: {
      logoPaths: ['international/euronews-int.png'],
      bg: '#1E3A8A',
      accent: '#60A5FA',
      label: 'euronews',
    },
  },
  {
    patterns: [/\bsky\s*sports\b/],
    meta: {
      logoPaths: ['united-kingdom/sky-sports-main-event-uk.png'],
      bg: '#1E3A8A',
      accent: '#EF4444',
      label: 'SkySports',
    },
  },
  {
    patterns: [/\bhbo\b/],
    meta: {
      logoPaths: ['united-states/hbo-us.png'],
      bg: '#18181B',
      accent: '#E2E8F0',
      label: 'HBO',
    },
  },
  {
    patterns: [/\bespn\b/],
    meta: {
      logoPaths: ['united-states/espn-us.png'],
      bg: '#B91C1C',
      accent: '#F87171',
      label: 'ESPN',
    },
  },
];

/**
 * Strips country prefixes ("ES:", "ES |", "[ES]"), IPTV quality/codec suffixes
 * ("FHD", "UHD", "4K", "HD", "SD", "HEVC", "H265", "RAW", "VIP", "BACKUP") and accents.
 */
export function cleanChannelNameForLogo(rawName: string): string {
  return (rawName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^\s*(?:\[[A-Z]{2,4}\]|[A-Z]{2,4}\s*[:|/-]\s*|ESPANA\s*[:|/-]\s*|SPAIN\s*[:|/-]\s*)/i, '')
    .replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(/\b(4K|UHD|FHD|HD|SD|HEVC|H\.?265|H\.?264|1080P|720P|60FPS|50FPS|RAW|VIP|BACKUP|BK|MULTI|ES|ESP|SPAIN|ESPANA)\b/gi, ' ')
    .replace(/[|•·_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const BRAND_META_CACHE = new Map<string, ChannelBrandMeta | null>();
const MAX_BRAND_CACHE_SIZE = 4000;

function findChannelBrandMeta(channelName: string): ChannelBrandMeta | null {
  if (!channelName) return null;
  if (BRAND_META_CACHE.has(channelName)) {
    return BRAND_META_CACHE.get(channelName) ?? null;
  }

  const cleaned = cleanChannelNameForLogo(channelName);
  let matched: ChannelBrandMeta | null = null;
  if (cleaned) {
    for (let i = 0; i < CHANNEL_CATALOG.length; i++) {
      const entry = CHANNEL_CATALOG[i];
      if (entry.patterns.some((re) => re.test(cleaned))) {
        matched = entry.meta;
        break;
      }
    }
  }

  if (BRAND_META_CACHE.size >= MAX_BRAND_CACHE_SIZE) {
    BRAND_META_CACHE.clear();
  }
  BRAND_META_CACHE.set(channelName, matched);
  return matched;
}

function isUsableImageUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^data:image\//i.test(trimmed)) return true;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  // Ignore obvious broken placeholders
  if (/localhost|127\.0\.0\.1|example\.com/i.test(trimmed)) return false;
  return true;
}

/**
 * Returns an ordered, deduplicated list of logo image URLs to try for a channel.
 * Works like TiviMate: tries the playlist's `tvg-logo` first (when valid), then
 * automatically falls back to verified broadcast logos (Cuatro, La 1, Antena 3,
 * Telecinco, laSexta, Movistar+, DAZN, etc.) if missing or broken.
 */
export function resolveChannelLogoCandidates(channelName: string, providedLogo?: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const push = (url?: string) => {
    if (!url) return;
    const clean = url.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    candidates.push(clean);
  };

  if (isUsableImageUrl(providedLogo)) {
    push(providedLogo);
  }

  const brand = findChannelBrandMeta(channelName);
  if (brand) {
    for (const relPath of brand.logoPaths) {
      push(`${TV_LOGOS_CDN}/${relPath}`);
    }
  }

  return candidates;
}

/**
 * Returns authentic brand accent & crisp wordmark metadata when all remote logo
 * URLs fail (or when offline), replacing generic initials with recognizable TV emblems.
 */
export function getChannelBrandFallback(
  channelName: string
): { bg: string; accent: string; label: string } | null {
  const brand = findChannelBrandMeta(channelName);
  if (!brand) return null;
  return {
    bg: brand.bg,
    accent: brand.accent,
    label: brand.label,
  };
}
