# Other people's work inside HQ

Edit with Claude for reels uses ideas, numbers and formulas from five open projects. The code was rewritten for HQ; nothing
of theirs is installed or run.

| Project | License | What HQ took | Where |
| --- | --- | --- | --- |
| ffmpeg-skill (github.com/kajisho5/ffmpeg-skill) | MIT, Copyright (c) 2026 kajisho5 | ffmpeg recipes for steadying, speed changes and transitions | server/reelfx.js |
| video-editing-skill (github.com/social-media-skills/video-editing-skill) | MIT, Copyright (c) 2026 Frank Heijdenrijk | rules and numbers for ums, repeats, start-overs, pauses and cut-hiding zooms | server/talkclean.js, server/transcribe.py |
| charles-skills (github.com/LemonFace0309/charles-skills) | MIT, Copyright (c) 2026 Charles Liu | the clipped-word test, where Instagram's buttons sit | server/talkclean.js, server/reelrecipe.js |
| claude-video-editing-skills (github.com/Viprasol-Tech/claude-video-editing-skills) | MIT, Copyright (c) 2026 Viprasol | the color looks' math and the beat finder | server/looks.js, server/beats.py |
| HyperFrames (github.com/heygen-com/hyperframes) | Apache 2.0, Copyright 2026 HeyGen, Inc. | shapes and timing of the count-up, hand-drawn circle and arrow, and name tag. Changed: redrawn as .ass vector drawings instead of web pages | server/reeldraw.js |

Used as they are, not part of this repository. `bash install.sh --editing` downloads them from their own pages, into
app/hq/data, and checks the files against the versions HQ was tested with:

- DeepFilterNet 0.5.6 (github.com/Rikorose/DeepFilterNet), MIT or Apache 2.0, Copyright (c) 2021 Hendrik Schröter. It cuts
  wind and background noise. server/reelfx.js runs it with no internet and no access to the owner's files.
- faster-whisper 1.2.1 (github.com/SYSTRAN/faster-whisper), MIT, and its base.en speech model
  (huggingface.co/Systran/faster-whisper-base.en), MIT. They write down what is said in a video, on this Mac.

Two fonts come with HQ: Poppins and Inter, both under the SIL Open Font License (fonts-OFL.txt).

The Apache 2.0 license is in hyperframes-LICENSE.txt. The MIT license, for the projects above that use it:

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
