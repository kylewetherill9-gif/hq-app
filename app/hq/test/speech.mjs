// The editing tools, tried for real after install.ps1 -Editing (or install.sh --editing): the computer says two sentences, and
// HQ has to hear them, with times, and find the beat of a click track. Nothing leaves this computer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import path, { WIN, FFMPEG } from '../server/platform.js';
import { videoContext } from '../server/videoask.js';
import { beatsOf } from '../server/reelfx.js';
import { probe } from '../server/media.js';

const TMP = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-say-')), 'made here'), at = (f) => path.join(TMP, f);
fs.mkdirSync(TMP);
const SAY = 'We painted the whole kitchen in two days. Then we cleaned the garage.';
const ff = (...a) => cp.execFileSync(FFMPEG, ['-y', '-v', 'error', ...a]);
try {
  const voice = at(WIN ? 'voice.wav' : 'voice.aiff');
  if (WIN) cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Speech; $v = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v.SetOutputToWaveFile($env:HQ_WAV); $v.Speak($env:HQ_SAY); $v.Dispose()'], { env: { ...process.env, HQ_WAV: voice, HQ_SAY: SAY } });
  else cp.execFileSync('say', ['-o', voice, SAY]);
  await Promise.all([
    ff('-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-i', voice, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', at('talk.mp4')),
    ff('-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*90*t)*exp(-18*mod(t,0.5))+0.2*random(0)*exp(-60*mod(t,0.5))':d=16:s=44100", at('beat.wav')),
  ]);
  const [ctx, beat] = await Promise.all([probe(at('talk.mp4')).then((m) => videoContext({ id: 'say', media: [m], meta: {} })), beatsOf(at('beat.wav'))]);
  const clip = (ctx.clips || ctx)[0], words = (clip.segments || []).flatMap((s) => s.words || []), heard = words.map((w) => w[2]).join(' ');
  console.log('Heard:', heard); console.log('Beat:', JSON.stringify(beat).slice(0, 160));
  for (const w of ['painted', 'kitchen', 'garage']) assert.ok(heard.toLowerCase().includes(w), `did not hear “${w}”`);
  assert.ok(words.every(([s, e], i) => e >= s && (!i || s >= words[i - 1][0])), 'the words have no good times');
  assert.ok(JSON.stringify(beat).length > 20);
  console.log('✓ HQ hears speech and finds the beat on this computer');
} finally { fs.rmSync(path.dirname(TMP), { recursive: true, force: true }); }
