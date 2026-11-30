import Alexa from 'ask-sdk-core';
import AdapterPkg from 'ask-sdk-express-adapter';
import { config } from './config.js';
import { listPlaylists, findBestMatch } from './playlists.js';
import { allTrackIds, getTrack } from './library.js';
import {
  loadState, saveState, newQueue, addPlay, nextIndex, indexFromToken, setShuffle, recordPlay,
} from './player.js';

const { ExpressAdapter } = AdapterPkg;

// --------------------------------------------------------------------------- Hilfsfunktionen

const reqType = (hi) => Alexa.getRequestType(hi.requestEnvelope);
const intentName = (hi) => (reqType(hi) === 'IntentRequest' ? Alexa.getIntentName(hi.requestEnvelope) : null);
const isIntent = (...names) => (hi) => names.includes(intentName(hi));
const deviceKey = (hi) => Alexa.getDeviceId(hi.requestEnvelope) || Alexa.getUserId(hi.requestEnvelope);

const esc = (s) => String(s ?? '')
  .replace(/&/g, ' und ').replace(/</g, ' ').replace(/>/g, ' ').replace(/"/g, '').replace(/\s+/g, ' ').trim();

function joinDe(items) {
  const a = items.map(esc);
  if (a.length <= 1) return a.join('');
  return `${a.slice(0, -1).join(', ')} und ${a[a.length - 1]}`;
}

/** Übernimmt Position & Offset aus dem Kontext (was gerade wirklich läuft). */
function syncFromContext(hi, s) {
  const ap = hi.requestEnvelope.context?.AudioPlayer;
  if (!s || !ap?.token) return;
  const i = indexFromToken(s, ap.token);
  if (i >= 0) {
    s.index = i;
    if (typeof ap.offsetInMilliseconds === 'number') s.offsetMs = ap.offsetInMilliseconds;
  }
}

const ALL_QUERIES = new Set(['alles', 'alle', 'alle songs', 'alle lieder', 'alle titel', 'meine musik', 'alles zufaellig']);

function startPlayback(hi, trackIds, label, shuffle, intro) {
  const rb = hi.responseBuilder;
  const s = newQueue(trackIds, label, shuffle);
  const idx = addPlay(rb, s, 0);
  if (idx < 0) {
    return rb.speak('Ich konnte keinen abspielbaren Titel finden.').withShouldEndSession(true).getResponse();
  }
  s.index = idx;
  saveState(deviceKey(hi), s);
  if (config.announcePlayback && intro) rb.speak(intro);
  return rb.withShouldEndSession(true).getResponse();
}

function playAll(hi) {
  const ids = allTrackIds();
  if (!ids.length) {
    return hi.responseBuilder
      .speak('Deine Bibliothek ist leer. Lege MP3-Dateien in den Musikordner des Servers und starte einen Scan.')
      .withShouldEndSession(true).getResponse();
  }
  return startPlayback(hi, ids, 'Alle Titel', true, `Ich spiele alle ${ids.length} Titel in zufälliger Reihenfolge.`);
}

function playlistHint() {
  const names = listPlaylists().slice(0, 6).map((p) => p.name);
  return names.length ? `Verfügbar sind zum Beispiel ${joinDe(names)}.` : 'Es sind noch keine Playlists angelegt.';
}

function resume(hi, withSpeech) {
  const rb = hi.responseBuilder;
  const s = loadState(deviceKey(hi));
  if (!s || !s.queue.length) {
    if (!withSpeech) return rb.getResponse();
    return rb.speak('Es gibt nichts zum Fortsetzen. Welche Playlist soll ich spielen?')
      .reprompt('Welche Playlist soll ich spielen?').getResponse();
  }
  const idx = addPlay(rb, s, s.index, { offset: s.offsetMs });
  if (idx >= 0 && idx !== s.index) { s.index = idx; s.offsetMs = 0; saveState(deviceKey(hi), s); }
  if (withSpeech) rb.withShouldEndSession(true);
  return rb.getResponse();
}

function skip(hi, dir, withSpeech) {
  const rb = hi.responseBuilder;
  const key = deviceKey(hi);
  const s = loadState(key);
  if (!s || !s.queue.length) {
    return withSpeech ? rb.speak('Gerade läuft nichts.').withShouldEndSession(true).getResponse() : rb.getResponse();
  }
  syncFromContext(hi, s);
  const target = dir > 0 ? nextIndex(s) : Math.max(0, s.index - 1);
  if (target < 0) {
    return withSpeech ? rb.speak('Das war der letzte Titel.').withShouldEndSession(true).getResponse() : rb.getResponse();
  }
  const idx = addPlay(rb, s, target);
  if (idx >= 0) { s.index = idx; s.offsetMs = 0; s.failCount = 0; saveState(key, s); }
  if (withSpeech) rb.withShouldEndSession(true);
  return rb.getResponse();
}

function stop(hi) {
  const key = deviceKey(hi);
  const s = loadState(key);
  if (s) { syncFromContext(hi, s); saveState(key, s); }
  return hi.responseBuilder.addAudioPlayerStopDirective().withShouldEndSession(true).getResponse();
}

// --------------------------------------------------------------------------- Intent-Handler

const LaunchHandler = {
  canHandle: (hi) => reqType(hi) === 'LaunchRequest',
  handle(hi) {
    const pls = listPlaylists();
    const name = esc(config.skillName);
    if (!pls.length) {
      return hi.responseBuilder
        .speak(`Willkommen bei ${name}. Es sind noch keine Playlists angelegt. Du kannst sie in der Weboberfläche anlegen, oder sage: spiele alles.`)
        .reprompt('Was möchtest du hören?').getResponse();
    }
    const examples = pls.slice(0, 4).map((p) => p.name);
    return hi.responseBuilder
      .speak(`Willkommen bei ${name}. Du hast ${pls.length === 1 ? 'eine Playlist' : `${pls.length} Playlists`}, zum Beispiel ${joinDe(examples)}. Welche soll ich spielen?`)
      .reprompt('Welche Playlist soll ich spielen?').getResponse();
  },
};

const PlayPlaylistHandler = {
  canHandle: isIntent('PlayPlaylistIntent'),
  handle(hi) {
    const value = Alexa.getSlotValue(hi.requestEnvelope, 'playlist');
    if (!value) {
      return hi.responseBuilder.speak('Welche Playlist soll ich spielen?')
        .reprompt(`Welche Playlist soll ich spielen? ${playlistHint()}`).getResponse();
    }
    const v = value.toLowerCase().trim();
    if (ALL_QUERIES.has(v)) return playAll(hi);

    const m = findBestMatch(value);
    console.log(`[alexa] "${value}" →`, m ? `${m.type} "${m.label}" (${m.score.toFixed(2)}, ${m.trackIds.length} Titel)` : 'kein Treffer');
    if (!m || !m.trackIds.length) {
      return hi.responseBuilder
        .speak(`Zu ${esc(value)} habe ich nichts gefunden. ${playlistHint()} Welche soll ich spielen?`)
        .reprompt('Welche Playlist soll ich spielen?').getResponse();
    }
    const label = esc(m.spokenLabel || m.label);
    const intro = {
      playlist: `Ich spiele die Playlist ${label}`,
      album: `Ich spiele das Album ${label}`,
      artist: `Ich spiele Musik von ${label}`,
      folder: `Ich spiele den Ordner ${label}`,
    }[m.type] + (m.shuffle ? ' in zufälliger Reihenfolge.' : '.');
    return startPlayback(hi, m.trackIds, m.label, m.shuffle, intro);
  },
};

const PlayAllHandler = { canHandle: isIntent('PlayAllIntent'), handle: playAll };

const ListPlaylistsHandler = {
  canHandle: isIntent('ListPlaylistsIntent'),
  handle(hi) {
    const pls = listPlaylists();
    if (!pls.length) {
      return hi.responseBuilder.speak('Es sind noch keine Playlists angelegt. Sage: spiele alles, oder lege Playlists in der Weboberfläche an.')
        .reprompt('Was möchtest du hören?').getResponse();
    }
    const names = pls.slice(0, 15).map((p) => p.name);
    const more = pls.length > 15 ? ` und ${pls.length - 15} weitere` : '';
    return hi.responseBuilder.speak(`Du hast folgende Playlists: ${joinDe(names)}${more}. Welche soll ich spielen?`)
      .reprompt('Welche Playlist soll ich spielen?').getResponse();
  },
};

const NowPlayingHandler = {
  canHandle: isIntent('NowPlayingIntent'),
  handle(hi) {
    const s = loadState(deviceKey(hi));
    syncFromContext(hi, s);
    const t = s && getTrack(s.queue[s.index]);
    if (!t) return hi.responseBuilder.speak('Gerade läuft nichts.').withShouldEndSession(true).getResponse();
    const by = t.artist ? ` von ${esc(t.artist)}` : '';
    const from = s.label ? ` aus ${esc(s.label)}` : '';
    return hi.responseBuilder.speak(`Das ist ${esc(t.title)}${by}${from}.`).withShouldEndSession(true).getResponse();
  },
};

const PauseStopHandler = {
  canHandle: isIntent('AMAZON.PauseIntent', 'AMAZON.StopIntent', 'AMAZON.CancelIntent'),
  handle: stop,
};

const ResumeHandler = { canHandle: isIntent('AMAZON.ResumeIntent'), handle: (hi) => resume(hi, true) };
const NextHandler = { canHandle: isIntent('AMAZON.NextIntent'), handle: (hi) => skip(hi, 1, true) };
const PreviousHandler = { canHandle: isIntent('AMAZON.PreviousIntent'), handle: (hi) => skip(hi, -1, true) };

const StartOverHandler = {
  canHandle: isIntent('AMAZON.StartOverIntent', 'AMAZON.RepeatIntent'),
  handle(hi) {
    const s = loadState(deviceKey(hi));
    if (!s) return hi.responseBuilder.speak('Gerade läuft nichts.').withShouldEndSession(true).getResponse();
    syncFromContext(hi, s);
    s.offsetMs = 0;
    saveState(deviceKey(hi), s);
    addPlay(hi.responseBuilder, s, s.index);
    return hi.responseBuilder.withShouldEndSession(true).getResponse();
  },
};

const ShuffleLoopHandler = {
  canHandle: isIntent('AMAZON.ShuffleOnIntent', 'AMAZON.ShuffleOffIntent', 'AMAZON.LoopOnIntent', 'AMAZON.LoopOffIntent'),
  handle(hi) {
    const key = deviceKey(hi);
    const s = loadState(key);
    if (!s) return hi.responseBuilder.speak('Gerade läuft nichts.').withShouldEndSession(true).getResponse();
    syncFromContext(hi, s);
    const n = intentName(hi);
    let say;
    if (n === 'AMAZON.ShuffleOnIntent') { setShuffle(s, true); say = 'Zufallswiedergabe an.'; }
    if (n === 'AMAZON.ShuffleOffIntent') { setShuffle(s, false); say = 'Zufallswiedergabe aus.'; }
    if (n === 'AMAZON.LoopOnIntent') { s.loop = true; say = 'Wiederholung an.'; }
    if (n === 'AMAZON.LoopOffIntent') { s.loop = false; say = 'Wiederholung aus.'; }
    saveState(key, s);
    return hi.responseBuilder.speak(say).withShouldEndSession(true).getResponse();
  },
};

const HelpHandler = {
  canHandle: isIntent('AMAZON.HelpIntent'),
  handle: (hi) => hi.responseBuilder
    .speak(`Mit ${esc(config.skillName)} spielst du Musik von deinem eigenen Server. Sage zum Beispiel: spiele die Playlist Sommer, spiele alles, oder: welche Playlists gibt es. Während der Wiedergabe funktionieren Pause, weiter, nächster Titel und Zufallswiedergabe. ${playlistHint()} Was möchtest du hören?`)
    .reprompt('Was möchtest du hören?').getResponse(),
};

const FallbackHandler = {
  canHandle: isIntent('AMAZON.FallbackIntent'),
  handle: (hi) => hi.responseBuilder
    .speak('Das habe ich nicht verstanden. Sage zum Beispiel: spiele die Playlist Sommer.')
    .reprompt('Welche Playlist soll ich spielen?').getResponse(),
};

const NavigateHomeHandler = {
  canHandle: isIntent('AMAZON.NavigateHomeIntent'),
  handle: (hi) => hi.responseBuilder.withShouldEndSession(true).getResponse(),
};

const SessionEndedHandler = {
  canHandle: (hi) => reqType(hi) === 'SessionEndedRequest',
  handle(hi) {
    const r = hi.requestEnvelope.request;
    if (r.error) console.warn('[alexa] Session beendet mit Fehler:', r.reason, r.error);
    return hi.responseBuilder.getResponse();
  },
};

// --------------------------------------------------------------------------- AudioPlayer-Events

const AudioPlayerEventHandler = {
  canHandle: (hi) => reqType(hi).startsWith('AudioPlayer.'),
  handle(hi) {
    const r = hi.requestEnvelope.request;
    const rb = hi.responseBuilder;
    const key = deviceKey(hi);
    const s = loadState(key);
    if (!s) return rb.getResponse();
    const idx = indexFromToken(s, r.token);

    switch (r.type) {
      case 'AudioPlayer.PlaybackStarted':
        if (idx >= 0) {
          s.index = idx; s.offsetMs = r.offsetInMilliseconds || 0; s.failCount = 0; saveState(key, s);
          recordPlay(key, s, idx, s.offsetMs);
        }
        break;

      case 'AudioPlayer.PlaybackStopped':
        if (idx >= 0) { s.index = idx; s.offsetMs = r.offsetInMilliseconds || 0; saveState(key, s); }
        break;

      case 'AudioPlayer.PlaybackFinished':
        if (idx >= 0) {
          const n = nextIndex(s, idx);
          s.index = n >= 0 ? n : 0; // am Ende: "weiter" startet die Liste neu
          s.offsetMs = 0;
          saveState(key, s);
        }
        break;

      case 'AudioPlayer.PlaybackNearlyFinished': {
        if (idx < 0) break;
        const n = nextIndex(s, idx);
        if (n >= 0) addPlay(rb, s, n, { behavior: 'ENQUEUE', expectedPrev: r.token });
        break;
      }

      case 'AudioPlayer.PlaybackFailed': {
        console.error('[alexa] Wiedergabe fehlgeschlagen:', r.error?.type, r.error?.message, '| token', r.token);
        s.failCount = (s.failCount || 0) + 1;
        const n = idx >= 0 ? nextIndex(s, idx) : -1;
        if (n >= 0 && n !== idx && s.failCount <= 3) {
          const played = addPlay(rb, s, n);
          if (played >= 0) { s.index = played; s.offsetMs = 0; }
        }
        saveState(key, s);
        break;
      }
      default:
        break;
    }
    return rb.getResponse();
  },
};

// Hardware-Tasten / Touch-Steuerung am Echo (keine Sprachausgabe erlaubt)
const PlaybackControllerHandler = {
  canHandle: (hi) => reqType(hi).startsWith('PlaybackController.'),
  handle(hi) {
    switch (reqType(hi)) {
      case 'PlaybackController.PlayCommandIssued': return resume(hi, false);
      case 'PlaybackController.PauseCommandIssued': {
        const key = deviceKey(hi);
        const s = loadState(key);
        if (s) { syncFromContext(hi, s); saveState(key, s); }
        return hi.responseBuilder.addAudioPlayerStopDirective().getResponse();
      }
      case 'PlaybackController.NextCommandIssued': return skip(hi, 1, false);
      case 'PlaybackController.PreviousCommandIssued': return skip(hi, -1, false);
      default: return hi.responseBuilder.getResponse();
    }
  },
};

const ExceptionEncounteredHandler = {
  canHandle: (hi) => reqType(hi) === 'System.ExceptionEncountered',
  handle(hi) {
    console.error('[alexa] System.ExceptionEncountered:', JSON.stringify(hi.requestEnvelope.request.error));
    return hi.responseBuilder.getResponse();
  },
};

const ErrorHandler = {
  canHandle: () => true,
  handle(hi, error) {
    if (error.skillIdMismatch) throw error; // → HTTP 500, like a request for an unknown skill
    console.error('[alexa] Fehler:', error);
    const t = reqType(hi);
    if (t === 'IntentRequest' || t === 'LaunchRequest') {
      return hi.responseBuilder.speak('Da ist leider etwas schiefgelaufen.').withShouldEndSession(true).getResponse();
    }
    return hi.responseBuilder.getResponse();
  },
};

// Only accept requests for the configured skill. Checked per request (instead of
// withSkillId at build time) because the Skill ID can be changed in the web app.
const SkillIdInterceptor = {
  process(hi) {
    const id = hi.requestEnvelope.context?.System?.application?.applicationId
      || hi.requestEnvelope.session?.application?.applicationId;
    if (config.skillId && id !== config.skillId) {
      console.warn(`[alexa] rejected request for foreign skill ${id}`);
      throw Object.assign(new Error('Skill ID mismatch'), { skillIdMismatch: true });
    }
  },
};

const LogInterceptor = {
  process(hi) {
    if (!config.logAlexa) return;
    const r = hi.requestEnvelope.request;
    console.log(`[alexa] ${r.type}${r.intent ? ` ${r.intent.name}` : ''}${r.token ? ` token=${r.token}` : ''}`);
  },
};

// --------------------------------------------------------------------------- Aufbau

export function buildSkill() {
  const builder = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      AudioPlayerEventHandler,
      PlaybackControllerHandler,
      ExceptionEncounteredHandler,
      LaunchHandler,
      PlayPlaylistHandler,
      PlayAllHandler,
      ListPlaylistsHandler,
      NowPlayingHandler,
      PauseStopHandler,
      ResumeHandler,
      NextHandler,
      PreviousHandler,
      StartOverHandler,
      ShuffleLoopHandler,
      HelpHandler,
      FallbackHandler,
      NavigateHomeHandler,
      SessionEndedHandler,
    )
    .addRequestInterceptors(LogInterceptor, SkillIdInterceptor)
    .addErrorHandlers(ErrorHandler);
  return builder.create();
}

export function alexaRequestHandlers() {
  const adapter = new ExpressAdapter(buildSkill(), config.verifyAlexaSignature, config.verifyAlexaSignature);
  return adapter.getRequestHandlers();
}
