import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {registerHooks, stripTypeScriptTypes} from 'node:module';
import {parseArgs} from 'node:util';

const engineURL = new URL('../client/phoneQueue.ts', import.meta.url);
const emotionURL = new URL('../client/emotion.ts', import.meta.url);
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === './emotion' ? emotionURL.href : specifier, context);
  },
});
const engine = await import(engineURL.href);

const orderedConfidence = {verified: 1, high: 1, alta: 1, a: 1, b: 0.85, medium: 0.65,
  media: 0.65, c: 0.65, low: 0.25, baja: 0.25, d: 0.25, e: 0};
const toList = (value) => Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
const normalize = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const strings = (value) => toList(value).filter((v) => typeof v === 'string' && v.trim());
const labels = (...values) => new Set(values.flatMap(strings).map(normalize).filter(Boolean));
const genreAliases = new Map(Object.entries(JSON.parse(readFileSync(
  new URL('./research_likes_genres.json', import.meta.url), 'utf8'
))).map(([key, value]) => [normalize(key), value]));
const genreKey = (value) => genreAliases.get(value) ?? value;
const vocalCategories = new Set(['instrumental','vocal','a cappella']);
const instrumentAliases = new Map([
  ['chelo', 'cello'], ['violonchelo', 'cello'], ['violoncello', 'cello'],
  ['sintetizador', 'synthesizer'],
]);
const hasNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const evidenceURL = (source) => {
  try {
    const url = new URL(typeof source === 'string' ? source : source?.url);
    return url.protocol === 'https:' && !/(^|\.)spotify\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
};

function trackURI(value) {
  if (typeof value !== 'string') return null;
  const found = /^(?:spotify:track:|https:\/\/open\.spotify\.com\/track\/)?([A-Za-z0-9]{22})(?:\?[^#]*)?$/.exec(value);
  return found ? 'spotify:track:' + found[1] : null;
}

function recordingID(row) {
  return engine.normalizeISRC(row.recording_id ?? row.isrc ?? row.code ?? row.external_ids?.isrc);
}

function recordingLinks(rows) {
  const linked = new Map();
  for (const {source, isrcs} of rows) {
    assert.ok(evidenceURL(source), 'A recording link needs a public evidence URL.');
    const codes = new Set(isrcs.map(engine.normalizeISRC));
    assert.ok(!codes.has(null) && codes.size >= 2, 'Enter at least two valid ISRCs per link.');
    const group = 'linked:' + [...codes].sort().join(',');
    for (const code of codes) {
      assert.ok(!linked.has(code) || linked.get(code) === group, 'Conflicting recording links.');
      linked.set(code, group);
    }
  }
  return linked;
}

function normalizeTracks(rows = [], index = null, patches = {}) {
  const tracks = [];
  const excluded = {};
  const catalog = {patches: new Map(Object.entries(patches))};
  for (const outer of rows) {
    const row = outer?.track ?? outer?.item ?? outer;
    const transport = row && Object.hasOwn(row, 'spotify_uri') ? row.spotify_uri :
      row && Object.hasOwn(row, 'uri') ? row.uri : row?.id;
    const uri = trackURI(transport);
    const title = row?.title ?? row?.name;
    if (!uri || !title || row.is_playable === false || row.is_local || (row.type && row.type !== 'track')) {
      const reason = row?.is_playable === false || transport === null ? 'unavailable' : 'invalid_or_local';
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      continue;
    }
    const isrc = recordingID(row);
    const ref = isrc ?? uri.slice(14);
    const catalogKey = createHash('sha256').update('recordings-v1|' + ref).digest('hex');
    const key = Object.hasOwn(patches, uri) ? uri :
      Object.hasOwn(patches, ref) ? ref : catalogKey;
    const {hit, base} = index && row.tags === undefined ? engine.resolveRecording(index, isrc, key, catalog) :
      {hit: {}, base: {}};
    const artist = row.artist ?? row.artists?.map((a) => typeof a === 'string' ? a : a?.name)
      .filter(Boolean).join(', ') ?? 'Desconocido';
    tracks.push({tempo: null, ab_loudness: null, onset_rate: null, loudness: null, ...hit, ...row,
      id: tracks.length + 1, inputId: row.id, spotify_uri: uri, recording_id: isrc, title, artist,
      tags: row.tags ?? hit?.tags ?? [], emotion: row.emotion ?? {base, mine: base, count: 0}});
  }
  return {tracks, excluded};
}

function resolveRows(tracks, rows) {
  const byURI = new Map(), byISRC = new Map(), byInputID = new Map();
  function add(map, key, t) {
    if (key != null) map.set(key, [...(map.get(key) ?? []), t]);
  }
  for (const t of tracks) {
    add(byURI, t.spotify_uri, t);
    add(byISRC, t.recording_id, t);
    add(byInputID, t.inputId, t);
  }
  const accepted = new Map(), duplicateKeys = new Set(), rejected = {};
  for (const row of rows) {
    const uri = trackURI(row.spotify_uri ?? row.uri ?? row.spotify_id ?? row.id ?? row.track_id);
    const isrc = recordingID(row);
    const exportId = row.id ?? row.track_id;
    const matches = uri ? byURI.get(uri) : exportId != null ? byInputID.get(exportId) : byISRC.get(isrc);
    let reason;
    const sameURI = matches?.every((t) => t.spotify_uri === matches[0].spotify_uri);
    if (!matches?.length) reason = 'identity_not_in_library';
    else if (!sameURI) reason = 'multiple_versions';
    else if (isrc && matches.some((t) => t.recording_id && t.recording_id !== isrc)) reason = 'isrc_conflict';
    else if (duplicateKeys.has(matches[0].spotify_uri) || accepted.has(matches[0].spotify_uri)) {
      accepted.delete(matches[0].spotify_uri);
      duplicateKeys.add(matches[0].spotify_uri);
      reason = 'duplicate_annotations';
    }
    if (reason) rejected[reason] = (rejected[reason] ?? 0) + 1;
    else accepted.set(matches[0].spotify_uri, row);
  }
  return {accepted, rejected};
}

function signals(annotation) {
  const music = annotation?.musical ?? annotation?.music ?? {};
  const emotion = annotation?.emotional ?? annotation?.emotion ?? {};
  function confidence(field) {
    if (![...(field.sources ?? []), ...(annotation?.sources ?? []), field.source, annotation?.source]
      .some(evidenceURL)) return 0;
    const value = field.confidence ?? annotation?.confidence;
    if (hasNumber(value)) return value >= 0 && value <= 1 ? value : 0;
    return orderedConfidence[String(value).toLowerCase()] ?? 0.65;
  }
  const categories = labels(music.genre, music.genres, music.subgenre, music.subgenres);
  const mainGenre = new Set([...categories].filter((s) => !vocalCategories.has(s) &&
    !/^(influencia|influence|influences|influencias) /.test(s)));
  const influence = labels(music.influence, music.influences,
    [...categories].filter((s) => /^(influencia|influence|influences|influencias) /.test(s))
      .map((s) => s.slice(s.indexOf(' ') + 1)));
  const vocals = labels(music.vocalPresence, music.vocal_presence,
    [...categories].filter((s) => vocalCategories.has(s)));
  const instruments = new Map();
  for (const claim of music.instrumentation ?? []) {
    if (!claim.sources?.some(evidenceURL)) continue;
    const trust = orderedConfidence[String(claim.confidence).toLowerCase()] ?? 0;
    if (trust < orderedConfidence.medium) continue;
    for (const label of labels(claim.instruments)) {
      const instrument = instrumentAliases.get(label) ?? label;
      instruments.set(instrument, Math.max(trust, instruments.get(instrument) ?? 0));
    }
  }
  return {
    genre: new Set([...mainGenre].map(genreKey)),
    influence: new Set([...influence].map(genreKey)), vocals, instruments,
    mood: labels(emotion.labels, emotion.moods, emotion.tags),
    energy: hasNumber(emotion.energy) && emotion.energy >= 0 && emotion.energy <= 1 ? emotion.energy : null,
    musicalConfidence: confidence(music), emotionalConfidence: confidence(emotion),
    scope: music.scope ?? annotation?.scope ??
      (annotation?.status === 'género de catálogo' ? 'catalog_recording' :
        annotation?.status === 'con evidencia editorial' ? 'editorial_unspecified' : 'unknown'),
  };
}

const overlap = (a, b) => [...a].some((value) => b.has(value));
const both = (a, b) => a.size && b.size;

async function candidateEngine(factor = 1, recordingGap = 0) {
  // Use the current planner unchanged except for a deliberately small external score.
  const source = readFileSync(engineURL, 'utf8')
    .replace("'./emotion'", JSON.stringify(emotionURL.href));
  const seam = 'return cost - 0.25*Math.max(0,sign*(energy(t) ?? 0));';
  assert.equal(source.split(seam).length, 2, 'Check the pilot against the current planner.');
  const extra = `
function adjustment(a, b) {
  if (!a?.research || !b?.research) return 0;
  const x = a.research, y = b.research;
  function compare(a, b, weight, maximum) {
    if (!a.size || !b.size) return 0;
    for (const label of a) if (b.has(label)) return -maximum * weight;
    return maximum * weight;
  }
  const musicalTrust = Math.min(x.musicalConfidence, y.musicalConfidence);
  const emotionalTrust = Math.min(x.emotionalConfidence, y.emotionalConfidence);
  function cross(a, b) {
    for (const label of a) if (b.has(label)) return true;
    return false;
  }
  const influence = cross(x.influence,y.genre) || cross(y.influence,x.genre) ||
    cross(x.influence,y.influence) ? -0.025 * musicalTrust : 0;
  let instrumentOverlap = 0;
  for (const [instrument, trust] of x.instruments) {
    instrumentOverlap = Math.max(instrumentOverlap, Math.min(trust, y.instruments.get(instrument) ?? 0));
  }
  return compare(x.genre, y.genre, musicalTrust, 0.10)
    + influence - 0.04 * instrumentOverlap + compare(x.vocals, y.vocals, musicalTrust, 0.015)
    + compare(x.mood, y.mood, emotionalTrust, 0.04)
    + (x.energy != null && y.energy != null
      ? 0.04 * emotionalTrust * (Math.abs(x.energy - y.energy) - 0.5) : 0);
}`;
  let experimental = source.replace(seam,
    'return cost + ' + factor + '*(0.75*adjustment(last,t) + 0.25*adjustment(anchor,t)) ' +
    (recordingGap ? '+ (recentRecordings.has(recordingKey(t)) ? 2 : 0) ' : '') +
    '- 0.25*Math.max(0,sign*(energy(t) ?? 0));');
  if (recordingGap) {
    // An explicit experimental window replaces the default soft eight-position
    // spacing. Applying both would silently turn the one-position trial into eight.
    const spacing = 'if (alternate>=0 && alternateLow<=low+0.1) best=alternate;';
    assert.equal(source.split(spacing).length, 2, 'Check the default spacing rule.');
    experimental = experimental.replace(spacing, '');
    const score = 'const score = (t:Track) => {';
    const loop = 'while (remaining.length && s.upcoming.length<8) {';
    assert.equal(source.split(score).length, 2, 'Check the pilot scoring scope against the planner.');
    assert.equal(source.split(loop).length, 2, 'Check the pilot spacing against the planner.');
    experimental = experimental.replace(score, 'let recentRecordings = new Set();\n  ' + score)
      .replace(loop, `${loop}
    const gap = ${recordingGap};
    const previous = [
      ...s.history.slice(-gap).map(event => event.id), s.current_id,
      ...s.manual_queue.slice(-gap), ...s.upcoming,
    ].filter(id => id != null).slice(-gap);
    recentRecordings = new Set(previous.map(id => recordingKey(at(id))).filter(Boolean));`);
  }
  const code = stripTypeScriptTypes(experimental + extra + '\n' + recordingKey.toString(), {mode: 'strip'});
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

function anchorsFor(tracks, count, all) {
  if (all || tracks.length <= count) return tracks;
  const requested = tracks.filter((t) => /atravesao|^solenn$|^surrender$|^gil$|^el invisible$|^luciernagas$/
    .test(normalize(t.title)));
  const related = tracks.filter((t) => /milo j|peso pluma/.test(normalize(t.artist)) && !requested.includes(t));
  const priorities = [...requested, ...related].slice(0, Math.min(16, count));
  const rest = tracks.filter((t) => !priorities.includes(t));
  const known = [], unknown = [];
  for (const track of rest) {
    (track.research.musicalConfidence && track.research.genre.size ? known : unknown).push(track);
  }
  function spaced(rows, n) {
    const length = Math.min(n, rows.length);
    return Array.from({length}, (_, i) => rows[Math.floor((i + 0.5) * rows.length / length)]);
  }
  const extra = Math.max(count - priorities.length, 0);
  const covered = spaced(known, Math.max(Math.floor(extra / 2), extra - unknown.length));
  return [...priorities, ...covered, ...spaced(unknown, extra - covered.length)];
}

function recordingKey(track) {
  return track?.linked_recording ?? track?.recording_id;
}

function transitionSummary(sequences, heldOut) {
  const repeatGaps = [1, 3, 8];
  const stats = {transitions: 0, bothGenresSourced: 0, sharedGenre: 0, bothMoodsSourced: 0,
    sharedMood: 0, sharedCreditedInstrument: 0, repetition: 0, adjacentSameISRC: 0,
    independentRatings: 0, poorIndependent: 0,
    goodIndependent: 0, noComparableSignal: 0, sharedArtist: 0, unknownMusicOnEitherSide: 0,
    positionsComparableToAnchorGenre: 0, positionsOutsideAnchorGenre: 0, positionsWithISRC: 0,
    sameISRCWithinPositions: {1: 0, 3: 0, 8: 0}, linkedISRCWithinPositions: {1: 0, 3: 0, 8: 0}};
  for (const queue of sequences) for (let i = 1; i < queue.length; i++) {
    const from = queue[i - 1], to = queue[i], x = from.research, y = to.research;
    const anchor = queue[0].research;
    stats.transitions++;
    const genres = !!(x.musicalConfidence && y.musicalConfidence && both(x.genre, y.genre));
    const moods = !!(x.emotionalConfidence && y.emotionalConfidence && both(x.mood, y.mood));
    const sharedInstrument = [...x.instruments].some(([name, trust]) => trust && y.instruments.get(name));
    if (sharedInstrument) stats.sharedCreditedInstrument++;
    if (genres) {
      stats.bothGenresSourced++;
      if (overlap(x.genre, y.genre)) stats.sharedGenre++;
    }
    if (anchor.musicalConfidence && y.musicalConfidence && both(anchor.genre, y.genre)) {
      stats.positionsComparableToAnchorGenre++;
      if (!overlap(anchor.genre, y.genre)) stats.positionsOutsideAnchorGenre++;
    }
    if (moods) {
      stats.bothMoodsSourced++;
      if (overlap(x.mood, y.mood)) stats.sharedMood++;
    }
    if (!genres && !(x.musicalConfidence && y.musicalConfidence && both(x.vocals, y.vocals)))
      stats.unknownMusicOnEitherSide++;
    if (overlap(labels(from.artist.split(', ')), labels(to.artist.split(', ')))) stats.sharedArtist++;
    if (!genres && !moods && !sharedInstrument && !['tempo', 'ab_loudness', 'onset_rate'].some((k) =>
      hasNumber(from[k]) && hasNumber(to[k])) && !(from.tags.length && to.tags.length) &&
      !['valence','arousal'].some((k) => hasNumber(from.emotion?.mine?.[k]) && hasNumber(to.emotion?.mine?.[k])))
      stats.noComparableSignal++;
    if (from.spotify_uri === to.spotify_uri) stats.repetition++;
    if (to.recording_id) {
      stats.positionsWithISRC++;
      for (const gap of repeatGaps) {
        const previousTracks = queue.slice(Math.max(0, i - gap), i);
        if (previousTracks.some((previous) => previous.recording_id === to.recording_id)) {
          stats.sameISRCWithinPositions[gap]++;
        }
        if (to.linked_recording && previousTracks.some((previous) =>
          previous.linked_recording === to.linked_recording && previous.recording_id !== to.recording_id)) {
          stats.linkedISRCWithinPositions[gap]++;
        }
      }
    }
    const rating = heldOut.get(from.spotify_uri + '>' + to.spotify_uri);
    if (rating) {
      stats.independentRatings++;
      if (rating === 'poor') stats.poorIndependent++;
      if (rating === 'good') stats.goodIndependent++;
    }
  }
  stats.adjacentSameISRC = stats.sameISRCWithinPositions[1];
  return stats;
}

const labelOf = (track) => ({title: track.title, artist: track.artist, uri: track.spotify_uri});
const sessionOf = (tracks) => ({id: 'offline', title: 'Likes sample', tracks, web: true, pass_number: 1,
  revision: 0, current_id: null, upcoming: [], manual_queue: [], direction: 'seguir', history: []});
function queueFor(planner, tracks, id) {
  const queued = [id, ...planner.apply(sessionOf(tracks), 'play', {id}).upcoming];
  assert.equal(queued.length, new Set(queued).size);
  return queued.map((n) => tracks[n - 1]);
}

function readJSON(path) {
  const value = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  try { return JSON.parse(value); }
  catch { return value.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line)); }
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: {
    output: {type: 'string'}, catalog: {type: 'string'}, patches: {type: 'string'},
    holdout: {type: 'string'}, all: {type: 'boolean'}, anchors: {type: 'string'}, selftest: {type: 'boolean'},
    weight: {type: 'string'}, 'recording-gap': {type: 'string'}, 'recording-links': {type: 'string'},
    'avoid-consecutive-recording': {type: 'boolean'}, help: {type: 'boolean'},
  }});
  if (values.help || (!positionals.length && !values.selftest)) {
    console.log(`Usage: node scripts/research_likes_eval.mjs LIBRARY [ANNOTATIONS] [options]

  LIBRARY        Private JSON export with a tracks array.
  ANNOTATIONS    Private JSON annotations array or object with an annotations array.
  --catalog      Index path. Defaults to client/apk/out/catalog-va.bin.
  --patches      Private JSON object of published recording corrections.
  --output       New private JSON report with per-anchor queue details.
  --all          Compare every playable entry as an opener.
  --anchors N    Sample N openers. Defaults to 40.
  --holdout      Private documentary checks with from, to and rating fields.
  --weight N     Multiply the candidate's annotation score by N, from 0 to 2.
  --recording-gap N
                 Penalize a matching recording in the preceding N positions
                 of the candidate queue. N is an integer from 0 through 8; default 0.
  --recording-links
                 Private JSON array of {source, isrcs} with catalogue evidence
                 that different ISRCs refer to the same recording.
  --avoid-consecutive-recording
                 Alias for --recording-gap 1.
  --selftest     Check annotation matching, scoring and the optional safeguard.
`);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  const weight = Number(values.weight ?? 1);
  assert.ok(Number.isFinite(weight) && weight >= 0 && weight <= 2, 'Weight must be between 0 and 2.');
  const gapOption = values['recording-gap'];
  const recordingGap = Number(gapOption ?? (values['avoid-consecutive-recording'] ? 1 : 0));
  assert.ok(Number.isInteger(recordingGap) && recordingGap >= 0 && recordingGap <= 8,
    'Recording gap must be an integer between 0 and 8.');
  assert.ok(!values['avoid-consecutive-recording'] || recordingGap === 1,
    'Use --recording-gap N or --avoid-consecutive-recording.');
  const candidate = await candidateEngine(weight, recordingGap);
  if (values.selftest) {
    const unrestricted = await candidateEngine();
    const ids = ['R', 'D', 'P'].map((id) => 'spotify:track:' + id.repeat(22));
    const isrc = 'USTST2500001';
    const rows = ids.map((uri, i) => ({uri, title: ['Start', 'Distant', 'Related'][i], artist: 'A'+i,
      recording_id: i < 2 ? isrc : 'USTST2500002'}));
    const {tracks} = normalizeTracks(rows);
    assert.deepEqual(normalizeTracks([{id: ids[0].slice(14), uri: null, title: 'Unavailable'}]).excluded,
      {unavailable: 1});
    const input = ids.map((uri, i) => ({uri, musical: {genre: i === 1 ? 'piano' : 'rap'},
      personal: null, sources: ['https://example.org/fixture']}));
    const {accepted, rejected} = resolveRows(tracks, [...input, {isrc, genre: 'guess'},
      {uri: ids[1], code: 'USTST2500003'}]);
    assert.equal(accepted.size, 3);
    assert.deepEqual(rejected, {multiple_versions: 1, isrc_conflict: 1});
    const annotated = tracks.map((t) => ({...t, research: signals(accepted.get(t.spotify_uri))}));
    assert.equal(queueFor(unrestricted, annotated, 1)[1].title, 'Related');
    assert.deepEqual(queueFor(engine, tracks, 1), queueFor(unrestricted, tracks, 1));
    assert.equal(resolveRows(tracks, [input[0], input[0], input[0]]).accepted.size, 0);
    const unknown = signals({musical: {genre: 'rock'}, sources: ['https://open.spotify.com/track/xxx']});
    assert.equal(unknown.musicalConfidence, 0);
    const split = signals({musical: {genres: ['Instrumental','influencia funk','Trap']}});
    assert.deepEqual([...split.genre], ['trap']);
    assert.deepEqual([...split.influence], ['funk']);
    assert.deepEqual([...split.vocals], ['instrumental']);
    const creditsOnly = signals({musical: {instrumentation: [
      {instruments: ['Piano', 'Violonchelo'], confidence: 'medium', sources: ['https://example.org/credits']},
      {instruments: ['Cello'], confidence: 'high', sources: []},
      {instruments: ['Saxofón'], confidence: 'low', sources: ['https://example.org/uncertain']},
    ]}});
    assert.deepEqual([...creditsOnly.instruments], [['piano', 0.65], ['cello', 0.65]]);
    assert.equal(creditsOnly.genre.size, 0);
    assert.equal(creditsOnly.vocals.size, 0);
    const versions = tracks.map((t, i) => ({
      ...t, research: signals(input[i === 2 ? 1 : 0])
    }));
    assert.equal(queueFor(unrestricted, versions, 1)[1].id, 2);
    const extended = [...versions, ...Array.from({length: 7}, (_, i) => ({
      ...versions[2],
      id: i + 4,
      recording_id: 'USTST25' + String(i + 3).padStart(5, '0'),
      spotify_uri: 'spotify:track:' + String(i).repeat(22),
    }))];
    for (const gap of [1, 3, 8]) {
      const safeguarded = await candidateEngine(1, gap);
      const safer = queueFor(safeguarded, extended, 1);
      const alternatePosition = safer.findIndex(t => t.id === 2);
      assert.equal(alternatePosition, gap === 8 ? -1 : gap + 1);
      assert.equal(queueFor(safeguarded, versions.slice(0, 2), 1)[1].id, 2,
        'An alternate edition remains available when every other candidate is exhausted.');
      const manual = safeguarded.apply(sessionOf(extended), 'queue', {id: 2});
      const playing = safeguarded.apply(manual, 'play', {id: 1});
      assert.deepEqual(playing.manual_queue, [2], 'The safeguard cannot override a manual request.');
      const resumed = safeguarded.replan({...sessionOf(extended), current_id: 3, anchor: 1,
        history: [{id: 1, action: 'finished'}]});
      assert.equal(resumed.upcoming[0] === 2, gap === 1,
        'A recently finished recording is considered even when the current track differs.');
    }
    const crossCode = 'USTST2500030';
    const links = recordingLinks([{source: 'https://example.org/recording', isrcs: [isrc, crossCode]}]);
    const sharedSource = 'https://example.org/two-recordings';
    const separate = recordingLinks([
      {source: sharedSource, isrcs: [isrc, crossCode]},
      {source: sharedSource, isrcs: ['USTST2500040', 'USTST2500041']},
    ]);
    assert.notEqual(separate.get(isrc), separate.get('USTST2500040'));
    assert.throws(() => recordingLinks([
      {source: sharedSource, isrcs: [isrc, crossCode]},
      {source: sharedSource, isrcs: [isrc, 'USTST2500041']},
    ]), /Conflicting recording links/);
    const linkedTracks = extended.map((t) => {
      const recording_id = t.id === 2 ? crossCode : t.recording_id;
      return {...t, recording_id, linked_recording: links.get(recording_id)};
    });
    const safeguarded = await candidateEngine(1, 8);
    const unlinked = linkedTracks.map((t) => ({...t, linked_recording: undefined}));
    assert.ok(queueFor(safeguarded, unlinked, 1).some((t) => t.id === 2));
    assert.ok(!queueFor(safeguarded, linkedTracks, 1).some((t) => t.id === 2));
    const withoutLinks = queueFor(engine, linkedTracks, 1);
    assert.deepEqual(withoutLinks.map((t) => t.id), queueFor(engine, unlinked, 1).map((t) => t.id));
    assert.equal(transitionSummary([withoutLinks], new Map()).linkedISRCWithinPositions[8], 1);
    console.log('OK: matching, versions, sources, distinct ISRC links and recording gaps with manual and fallback.');
    return;
  }
  const requestedAnchors = Number(values.anchors ?? 40);
  assert.ok(Number.isSafeInteger(requestedAnchors) && requestedAnchors > 0, 'Anchors must be a positive integer.');
  const start = performance.now();
  const input = readJSON(positionals[0]);
  const annotationInput = positionals[1] ? readJSON(positionals[1]) : input.annotations ?? [];
  const annotationRows = Array.isArray(annotationInput) ? annotationInput : annotationInput.annotations ?? [];
  const indexPath = values.catalog ?? new URL('../client/apk/out/catalog-va.bin', import.meta.url);
  const index = existsSync(indexPath) ? readFileSync(indexPath) : null;
  const {tracks, excluded} = normalizeTracks(input.tracks ?? input.items ?? input.songs ?? input,
    index, values.patches ? readJSON(values.patches) : {});
  assert.ok(tracks.length, 'No playable entries identified.');
  const {accepted, rejected} = resolveRows(tracks, annotationRows);
  const links = values['recording-links'] ? recordingLinks(readJSON(values['recording-links'])) : new Map();
  const annotated = tracks.map((t) => ({...t, research: signals(accepted.get(t.spotify_uri)),
    linked_recording: links.get(t.recording_id)}));
  const holdout = values.holdout ? readJSON(values.holdout) : [];
  const heldOut = new Map();
  for (const {from, to, rating} of holdout) {
    if (['good','mixed','poor'].includes(rating) && trackURI(from) && trackURI(to)) {
      heldOut.set(trackURI(from) + '>' + trackURI(to), rating);
    }
  }
  const sampled = anchorsFor(annotated, requestedAnchors, values.all);
  const group = {baseline: [], enriched: []};
  const queues = sampled.map((anchor) => {
    const base = queueFor(engine, annotated, anchor.id);
    const next = queueFor(candidate, annotated, anchor.id);
    group.baseline.push(base);
    group.enriched.push(next);
    return {anchor: labelOf(anchor), baseline: base.slice(1).map(labelOf), enriched: next.slice(1).map(labelOf)};
  });
  const count = (predicate) => new Set(annotated.filter(predicate).map((t) => t.spotify_uri)).size;
  const sourcedGenre = (t) => t.research.genre.size && t.research.musicalConfidence;
  const acousticFields = (t) => ['tempo', 'ab_loudness', 'onset_rate'].some((k) => hasNumber(t[k]));
  const genres = annotated.filter(sourcedGenre).length;
  const scopeCounts = {};
  for (const track of annotated) {
    if (!(track.research.musicalConfidence && track.research.genre.size)) continue;
    const key = track.research.scope;
    scopeCounts[key] = (scopeCounts[key] ?? 0) + 1;
  }
  const stats = {
    occurrences: tracks.length, playableUniqueURIs: count(() => true), excluded, inputAnnotationRows: annotationRows.length,
    matchedAnnotations: accepted.size, rejected, baseCatalogIndex: !!index,
    afterGenreAnnotation: genres, occurrencesWithoutSourcedGenre: tracks.length - genres,
    uniqueURIsWithBaseTags: count((t) => t.tags.length),
    uniqueURIsWithAcoustics: count(acousticFields),
    uniqueURIsWithSourcedGenre: count(sourcedGenre),
    uniqueURIsWithoutSourcedGenreWithAcoustics: count((t) => !sourcedGenre(t) && acousticFields(t)),
    uniqueURIsWithoutSourcedGenreWithBaseTags: count((t) => !sourcedGenre(t) && t.tags.length),
    uniqueURIsWithoutSourcedGenreOrAcousticsOrBaseTags: count((t) =>
      !sourcedGenre(t) && !acousticFields(t) && !t.tags.length),
    uniqueURIsWithSourcedMood: count((t) => t.research.mood.size && t.research.emotionalConfidence),
    uniqueURIsWithCreditedInstruments: count((t) => [...t.research.instruments.values()].some(Boolean)),
    uniqueURIsWithSourcedVocalCategory: count((t) => t.research.vocals.size && t.research.musicalConfidence),
    genreEvidenceByScope: scopeCounts, personalInterpretationApplied: false, weight,
    recordingGap, avoidConsecutiveRecording: recordingGap > 0,
    anchors: sampled.length, heldOutEvidencePairs: heldOut.size,
    firstRecommendationChanged: queues.filter((q) => q.baseline[0]?.uri !== q.enriched[0]?.uri).length,
    baseline: transitionSummary(group.baseline, heldOut), enriched: transitionSummary(group.enriched, heldOut),
    elapsedMs: Math.round(performance.now() - start),
    caveats: ['Genre and mood overlap use the ranking inputs and measure behavior, not listener satisfaction.',
      'Compare independently rated transitions on the same denominator. Unrated transitions are unknown.',
      'A public URL is necessary for these experimental signals. The script cannot verify the cited claim.',
      'Personal ratings are excluded. Reviewed remote catalog corrections are included only with --patches.',
      'The repeat counters use the same fixed windows in each condition. Missing ISRCs cannot establish a repeat.'],
  };
  if (values.output) writeFileSync(values.output, JSON.stringify({stats, queues}, null, 2) + '\n', {flag:'wx'});
  console.log(JSON.stringify(stats, null, 2));
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
