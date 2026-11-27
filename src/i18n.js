// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and texts (in the language of the configuration), the status and the test
// button (both languages, Gladys picks). Times are shown in Pacific time, the
// time zone of the source; WSDOT texts (headlines, conditions, names) stay in
// English, the only language of the API.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    zoneDefault: ({ slot }) => `WSDOT zone ${slot}`,
    alertsFeature: 'Alerts in effect',
    highFeature: 'High priority alerts',
    summaryFeature: 'Summary',
    currentFeature: 'Current travel time',
    averageFeature: 'Average travel time',
    temperatureFeature: 'Temperature',
    conditionsFeature: 'Conditions',
    driveUpFeature: 'Drive-up spaces, next sailing',
    nextSailingFeature: 'Next sailing',
    routeDefault: ({ id }) => `WSDOT travel time ${id}`,
    passDefault: ({ id }) => `WSDOT pass ${id}`,
    terminalDefault: ({ id }) => `WSF terminal ${id}`,
    noAlert: 'No alert',
    alertCount: ({ count }) => (count === 1 ? '1 alert' : `${count} alerts`),
    more: ({ count }) => `${count} more`,
    road: 'Road',
    weather: 'Weather',
    advisory: 'Travel advisory in effect',
    noReport: 'No report',
    noSailing: 'No sailing listed',
    cancelled: 'cancelled',
    to: ({ name }) => `to ${name}`,
    spaces: ({ count, max }) =>
      max ? `${count} drive-up spaces of ${max}` : `${count} drive-up spaces`,
    spacesHidden: 'drive-up space not shown',
  },
  fr: {
    zoneDefault: ({ slot }) => `WSDOT zone ${slot}`,
    alertsFeature: 'Alertes en cours',
    highFeature: 'Alertes de priorité haute',
    summaryFeature: 'Résumé',
    currentFeature: 'Temps de parcours actuel',
    averageFeature: 'Temps de parcours moyen',
    temperatureFeature: 'Température',
    conditionsFeature: 'Conditions',
    driveUpFeature: 'Places sans réservation, prochaine traversée',
    nextSailingFeature: 'Prochaine traversée',
    routeDefault: ({ id }) => `WSDOT temps de parcours ${id}`,
    passDefault: ({ id }) => `WSDOT col ${id}`,
    terminalDefault: ({ id }) => `WSF terminal ${id}`,
    noAlert: 'Aucune alerte',
    alertCount: ({ count }) => (count === 1 ? '1 alerte' : `${count} alertes`),
    more: ({ count }) => `${count} de plus`,
    road: 'Route',
    weather: 'Météo',
    advisory: 'Avis aux voyageurs en vigueur',
    noReport: 'Aucun bulletin',
    noSailing: 'Aucune traversée annoncée',
    cancelled: 'annulée',
    to: ({ name }) => `vers ${name}`,
    spaces: ({ count, max }) =>
      max ? `${count} places sans réservation sur ${max}` : `${count} places sans réservation`,
    spacesHidden: 'places sans réservation non affichées',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A date and time in Pacific time: "Nov 27, 14:05 PT" / "27 nov., 14 h 05 (heure du Pacifique)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure du Pacifique)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} PT`;
}

/** A clock time in Pacific time: "14:05" / "14 h 05". */
export function formatClock(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return language === 'fr' ? `${p.hour} h ${p.minute}` : `${p.hour}:${p.minute}`;
}

const ERRORS = {
  required: { en: 'is required', fr: 'est obligatoire' },
  code_invalid: {
    en: 'is not an access code (letters, digits and dashes, as WSDOT sends it)',
    fr: "n'est pas un code d'accès (lettres, chiffres et tirets, tel que WSDOT l'envoie)",
  },
  not_a_number: { en: 'is not a number', fr: "n'est pas un nombre" },
  outside_wa: {
    en: 'places the zone outside Washington State (WSDOT covers Washington only)',
    fr: "place la zone hors de l'État de Washington (WSDOT ne couvre que Washington)",
  },
  radius: { en: 'must be between 1 and 100 km', fr: 'doit être entre 1 et 100 km' },
  list_invalid: {
    en: 'holds an invalid entry (60 characters at most each, no control character)',
    fr: 'contient une entrée invalide (60 caractères au plus chacune, sans caractère de contrôle)',
  },
  list_too_many: { en: 'names too many entries', fr: 'nomme trop d’entrées' },
  name_invalid: {
    en: 'is invalid (60 characters at most, no control character)',
    fr: 'est invalide (60 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of minutes between 5 and 60 (10 used)',
    fr: 'doit être un nombre entier de minutes entre 5 et 60 (10 utilisé)',
  },
};

/** "Field zone1_latitude is required" in both languages (never the value). */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

export const SOURCE_NAMES = {
  alerts: { en: 'Highway alerts', fr: 'Alertes routières' },
  travel: { en: 'Travel times', fr: 'Temps de parcours' },
  passes: { en: 'Mountain passes', fr: 'Cols de montagne' },
  ferries: { en: 'Ferries', fr: 'Ferries' },
};

const FAILURES = {
  network: { en: 'WSDOT could not be reached', fr: 'WSDOT injoignable' },
  timeout: { en: 'WSDOT did not answer in time', fr: "WSDOT n'a pas répondu à temps" },
  rate: { en: 'WSDOT asked to slow down (429)', fr: 'WSDOT demande de ralentir (429)' },
  server: { en: 'WSDOT server error', fr: 'erreur du serveur WSDOT' },
  http: { en: 'unexpected answer from WSDOT', fr: 'réponse inattendue de WSDOT' },
  denied: {
    en: 'access code not accepted on this service',
    fr: "code d'accès non accepté sur ce service",
  },
  format: {
    en: 'WSDOT answer not readable (its format may have changed), nothing published',
    fr: 'réponse de WSDOT illisible (son format a peut-être changé), rien publié',
  },
  too_big: { en: 'WSDOT answer too large', fr: 'réponse de WSDOT trop grande' },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full = status && kind !== 'rate' ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of WSDOT comes shortly.',
    fr: 'Démarrage : la première lecture de WSDOT arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noCode: {
    en: 'No valid access code: ask WSDOT for a free one (link above) and paste it here.',
    fr: "Aucun code d'accès valide : demandez-en un gratuit à WSDOT (lien ci-dessus) et collez-le ici.",
  },
  nothing: {
    en: 'Nothing to follow: fill in a zone, a travel time, a pass or a ferry terminal.',
    fr: 'Rien à suivre : renseignez une zone, un temps de parcours, un col ou un terminal de ferry.',
  },
  refused: ({ at }) => ({
    en: `WSDOT refused the access code (${at}): nothing is read until the code is changed or the button "Show the last read" is pressed (one try).`,
    fr: `WSDOT a refusé le code d'accès (${at}) : rien n'est lu tant que le code n'est pas changé ou que le bouton « Voir la dernière lecture » n'est pas pressé (un essai).`,
  }),
  retrying: {
    en: 'The access code is tried again now (one read); the status tells the result in a few seconds.',
    fr: "Le code d'accès est essayé de nouveau maintenant (une lecture) ; le statut donne le résultat dans quelques secondes.",
  },
  retryLater: ({ at }) => ({
    en: `The access code was tried less than 5 minutes ago: press again after ${at}.`,
    fr: `Le code d'accès a été essayé il y a moins de 5 minutes : pressez de nouveau après ${at}.`,
  }),
};

export function zoneLabel(zone, language) {
  return zone.name ?? t(language, 'zoneDefault', { slot: zone.slot });
}
