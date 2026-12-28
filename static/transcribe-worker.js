// Mamitik – transcription dans le navigateur avec Whisper (Transformers.js).
// Tout le calcul se fait sur l'appareil du visiteur : rien n'est envoyé au serveur.
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0";

env.allowLocalModels = false;   // modèles téléchargés depuis Hugging Face, puis gardés en cache

const MODELS = {
  rapide: "onnx-community/whisper-tiny",
  precis: "onnx-community/whisper-base",
};
const SAMPLE_RATE = 16000;
const CHUNK_SECONDS = 30;           // Whisper travaille par morceaux de 30 secondes

let asr = null;
let loadedKey = null;

async function getModel(key) {
  if (asr && loadedKey === key) return asr;
  const files = {};
  asr = await pipeline("automatic-speech-recognition", MODELS[key] || MODELS.rapide, {
    dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
    device: "wasm",
    progress_callback: (p) => {
      if (p.status === "progress" && p.total) {
        files[p.file] = [p.loaded, p.total];
        let loaded = 0, total = 0;
        for (const [l, t] of Object.values(files)) { loaded += l; total += t; }
        self.postMessage({ type: "download", loaded, total });
      }
    },
  });
  loadedKey = key;
  return asr;
}

self.onmessage = async (e) => {
  const { audio, model, language } = e.data;
  try {
    const run = await getModel(model);
    self.postMessage({ type: "ready" });

    const chunk = CHUNK_SECONDS * SAMPLE_RATE;
    const count = Math.max(1, Math.ceil(audio.length / chunk));
    for (let i = 0; i < count; i++) {
      const offset = i * CHUNK_SECONDS;
      const part = audio.subarray(i * chunk, Math.min((i + 1) * chunk, audio.length));
      if (part.length < SAMPLE_RATE * 0.3) continue;     // moins de 0,3 s : on ignore
      const options = { task: "transcribe", return_timestamps: true };
      if (language) options.language = language;
      const out = await run(part, options);
      const partEnd = offset + part.length / SAMPLE_RATE;
      const segments = (out.chunks && out.chunks.length ? out.chunks : [{ timestamp: [0, part.length / SAMPLE_RATE], text: out.text }])
        .map((c) => {
          const start = offset + (c.timestamp[0] ?? 0);
          const end = c.timestamp[1] == null ? partEnd : Math.min(offset + c.timestamp[1], partEnd);
          return { start, end: Math.max(end, start + 0.5), text: (c.text || "").trim() };
        })
        .filter((s) => s.text);
      self.postMessage({ type: "segments", segments, done: i + 1, count });
    }
    self.postMessage({ type: "finished" });
  } catch (err) {
    self.postMessage({ type: "error", message: String((err && err.message) || err) });
  }
};
