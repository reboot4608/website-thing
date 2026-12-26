import { KokoroTTS } from 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';

const SR = 24000;
let tts;
const silence = s => new Int16Array(Math.round(SR * s));

async function say(text) {
  const { audio } = await tts.generate(text, { voice: 'bf_emma' });
  return Int16Array.from(audio, v => Math.max(-1, Math.min(1, v)) * 32767);
}

function wav(parts) {
  const bytes = parts.reduce((n, p) => n + p.byteLength, 0);
  const h = new DataView(new ArrayBuffer(44));
  const str = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); h.setUint32(4, 36 + bytes, true); str(8, 'WAVEfmt ');
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, SR, true); h.setUint32(28, SR * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
  str(36, 'data'); h.setUint32(40, bytes, true);
  return new Blob([h.buffer, ...parts], { type: 'audio/wav' });
}

onmessage = async ({ data: { questions, perMark } }) => {
  try {
    if (!tts) {
      postMessage({ status: 'Downloading the voice (large, first time only)…' });
      tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'wasm' });
    }
    const numbers = [];
    for (const n of ['Three.', 'Two.', 'One.']) {
      const c = (await say(n)).slice(0, SR);
      numbers.push(c, silence(1 - c.length / SR));
    }
    const out = [await say(`There are ${questions.length} questions.`), silence(1.5)];
    for (const [i, { q, marks, a }] of questions.entries()) {
      postMessage({ status: `Recording question ${i + 1} of ${questions.length}…` });
      out.push(await say(`Question ${i + 1}. ${marks} mark${marks > 1 ? 's' : ''}. ${q}`));
      out.push(silence(Math.max(0, perMark * marks - 3)), ...numbers);
      // Long answers are spoken a sentence at a time so the voice model does not cut them off.
      for (const s of `Answer. ${a}`.match(/[^.!?]+[.!?]*/g)) if (s.trim()) out.push(await say(s.trim()));
      out.push(silence(3));
    }
    postMessage({ blob: wav(out) });
  } catch (e) {
    postMessage({ error: e.message || String(e) });
  }
};
