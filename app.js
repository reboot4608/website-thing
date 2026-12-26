import generate from './generate.js';
const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2);

const db = await new Promise((ok, no) => {
  const r = indexedDB.open('revision-quiz', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('sets', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const run = (mode, fn) => new Promise((ok, no) => {
  const t = db.transaction('sets', mode), r = fn(t.objectStore('sets'));
  t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error);
});
const all = () => run('readonly', s => s.getAll());
const save = set => run('readwrite', s => s.put(set)).catch(e => alert('Could not save: ' + e.message));

let cur = null, busy = false, urls = [];
const url = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
const status = t => $('status').textContent = t;

async function showLibrary() {
  cur = null; $('audio').pause();
  $('editor').hidden = true; $('library').hidden = false;
  const sets = await all(), find = $('search').value.toLowerCase();
  $('subjects').replaceChildren(...[...new Set(sets.map(s => s.subject))].map(value => el('option', { value })));
  const tree = {};
  for (const s of sets) {
    const text = [s.subject, s.topic, s.subtopic, ...s.questions.map(q => q.q)].join(' ').toLowerCase();
    if (text.includes(find)) ((tree[s.subject] ??= {})[s.topic] ??= []).push(s);
  }
  const folder = (name, kids) => el('details', { open: true }, el('summary', { textContent: name }), ...kids);
  $('tree').replaceChildren(...Object.keys(tree).sort().map(sub => folder(sub,
    Object.keys(tree[sub]).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(top => folder(top,
      tree[sub][top].sort((a, b) => a.subtopic.localeCompare(b.subtopic, undefined, { numeric: true })).map(s =>
        el('button', { className: 'plain', onclick: () => open(s),
          textContent: `${s.subtopic} (${s.questions.length})${s.rating ? ' · ' + s.rating : ''}` })))))));
  if (!sets.length) $('tree').textContent = 'No quizzes yet.';
}

function open(set) {
  cur = set; urls.forEach(URL.revokeObjectURL); urls = [];
  $('library').hidden = true; $('editor').hidden = false;
  $('title').textContent = `${set.subject} › ${set.topic} › ${set.subtopic}`;
  $('rating').value = set.rating || '';
  status(''); drawShots(); drawQuestions(); drawAudio();
}

function drawShots() {
  $('shots').replaceChildren(...cur.images.map((b, i) => el('details', {}, el('summary', { textContent: `Screenshot ${i + 1}` }),
    el('img', { src: url(b), alt: `Screenshot ${i + 1}` }),
    el('button', { className: 'plain', textContent: 'Remove', onclick: () => { cur.images.splice(i, 1); save(cur); drawShots(); } }))));
}

function changed() { cur.audio = null; save(cur); drawAudio(); }

function drawQuestions() {
  $('questions').replaceChildren(...cur.questions.map((item, i) => {
    const field = (key, props) => el(key === 'marks' ? 'input' : 'textarea',
      { ...props, value: item[key], onchange: e => { item[key] = key === 'marks' ? Math.max(1, Math.round(+e.target.value) || 1) : e.target.value; changed(); } });
    return el('div', { className: 'q' }, el('b', { textContent: `Question ${i + 1}` }),
      field('q', { rows: 2, placeholder: 'Question' }), el('label', {}, 'Marks', field('marks', { type: 'number', min: 1 })),
      field('a', { rows: 2, placeholder: 'Answer' }),
      el('button', { className: 'plain', textContent: 'Remove', onclick: () => { cur.questions.splice(i, 1); changed(); drawQuestions(); } }));
  }));
}

function drawAudio() {
  $('player').hidden = !cur.audio;
  if (!cur.audio) { $('audio').removeAttribute('src'); return; }
  $('audio').src = $('download').href = url(cur.audio);
  $('download').download = `${cur.subtopic}.wav`;
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: cur.subtopic, artist: cur.topic });
}

// Phone photos are shrunk so they fit the server's request limit.
async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = el('canvas', { width: img.width * k, height: img.height * k });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
}
const toDataURL = blob => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });

$('create').onclick = async () => {
  const [subject, topic, subtopic] = ['subject', 'topic', 'subtopic'].map(i => $(i).value.trim());
  if (!subject || !topic || !subtopic) return alert('Fill in all three boxes.');
  const set = { id: uid(), subject, topic, subtopic, rating: '', images: [], questions: [], audio: null };
  await save(set); $('topic').value = $('subtopic').value = ''; open(set);
};
$('search').oninput = showLibrary;
$('home').onclick = showLibrary;
$('rating').onchange = e => { cur.rating = e.target.value; save(cur); };
$('shot').onchange = async e => {
  const set = cur;
  for (const f of e.target.files) {
    try { set.images.push(await shrink(f)); } catch { alert('Could not read ' + f.name); }
  }
  e.target.value = ''; await save(set); if (cur === set) drawShots();
};

$('password').value = localStorage.getItem('gemini-key') || '';
$('generate').onclick = async () => {
  if (!cur.images.length) return status('Add a screenshot first.');
  if (!$('password').value.trim()) return status('Enter your Gemini API key first.');
  const set = cur, button = $('generate'); button.disabled = true;
  localStorage.setItem('gemini-key', $('password').value);
  try {
    const found = [];
    for (const [i, image] of set.images.entries()) {
      status(`Reading screenshot ${i + 1} of ${set.images.length}…`);
      found.push(...await generate((await toDataURL(image)).split(',')[1], $('extra').value, $('password').value.trim()));
    }
    set.questions.push(...found); set.audio = null; await save(set);
    if (cur === set) { drawQuestions(); drawAudio(); status('Check the answers, then make the audio.'); }
  } catch (e) { status(e.message); }
  button.disabled = false;
};
$('add').onclick = () => { cur.questions.push({ q: '', marks: 1, a: '' }); changed(); drawQuestions(); };
$('paste').onclick = () => {
  for (const line of $('bulk').value.split('\n')) {
    const [q, marks, ...a] = line.split('|').map(s => s.trim());
    if (q) cur.questions.push({ q, marks: parseInt(marks) || 1, a: a.join(', ') });
  }
  $('bulk').value = ''; changed(); drawQuestions();
};

let worker;
$('record').onclick = () => {
  const set = cur, questions = set.questions.filter(q => q.q.trim() && q.a.trim());
  if (busy) return status('Another recording is still running.');
  if (!questions.length) return status('Add at least one question with an answer.');
  busy = true; $('record').disabled = true; status('Starting…');
  const snapshot = JSON.stringify(set.questions);
  const done = () => { busy = false; $('record').disabled = false; };
  worker ??= new Worker('tts-worker.js', { type: 'module' });
  worker.onmessage = async ({ data }) => {
    if (data.status) return status(data.status);
    done();
    if (data.error) return status('Could not make audio: ' + data.error);
    const latest = (await all()).find(s => s.id === set.id);
    if (!latest) return;
    const target = cur?.id === set.id ? cur : latest;
    if (JSON.stringify(target.questions) !== snapshot) return status('Questions changed. Make the audio again.');
    target.audio = data.blob; await save(target);
    if (cur === target) { drawAudio(); status('Ready.'); }
  };
  worker.onerror = () => { done(); worker = null; status('The voice could not load. Check your connection.'); };
  worker.postMessage({ questions, perMark: Math.max(5, +$('perMark').value || 20) });
};

const audio = $('audio');
const skip = s => { if (isFinite(audio.duration)) audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + s)); };
$('back').onclick = () => skip(-10); $('fwd').onclick = () => skip(10);
if ('mediaSession' in navigator) {
  const handlers = { play: () => audio.play(), pause: () => audio.pause(),
    nexttrack: () => skip(10), previoustrack: () => skip(-10), seekforward: () => skip(10), seekbackward: () => skip(-10) };
  for (const [k, fn] of Object.entries(handlers)) try { navigator.mediaSession.setActionHandler(k, fn); } catch {}
  audio.onplay = () => navigator.mediaSession.playbackState = 'playing';
  audio.onpause = () => navigator.mediaSession.playbackState = 'paused';
}

$('delete').onclick = async () => {
  if (!confirm('Delete this quiz?')) return;
  await run('readwrite', s => s.delete(cur.id)); showLibrary();
};
$('export').onclick = async () => {
  const sets = await Promise.all((await all()).map(async s => ({ ...s, audio: null, images: await Promise.all(s.images.map(toDataURL)) })));
  el('a', { href: url(new Blob([JSON.stringify(sets)], { type: 'application/json' })), download: 'revision-quizzes.json' }).click();
};
$('import').onchange = async e => {
  try {
    for (const s of JSON.parse(await e.target.files[0].text())) {
      if (![s.subject, s.topic, s.subtopic].every(v => typeof v === 'string') || !Array.isArray(s.questions)) throw 0;
      const images = await Promise.all((s.images || []).filter(d => d.startsWith('data:image/')).map(async d => (await fetch(d)).blob()));
      await save({ ...s, id: s.id || uid(), images, audio: null });
    }
    showLibrary();
  } catch { alert('That is not a valid backup file.'); }
  e.target.value = '';
};
showLibrary();
