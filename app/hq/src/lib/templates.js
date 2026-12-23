// Format templates for the post editor: picking one sets the format and fills the outline. Add your own to the list.
// Plain JS so the server can read them too.
export const TEMPLATES = [
  { name: 'Wrong vs right', kind: 'reel', format: 'Reel', ending: 'What do you do differently?',
    script: 'FILM: two takes of the same thing, the wrong way first.\nREEL 15 to 25s.\n1. 0-2s. On screen: WRONG. The mistake, real sound.\n2. 2-10s. On screen: RIGHT. Same spot, your way.\n3. Face to camera or text: the one thing that changed.\nEND: "What do you do differently?"' },
  { name: 'Old way vs new way carousel', kind: 'carousel', format: 'Carousel', ending: 'Save this.',
    script: 'NO FILMING. Carousel, 6 slides. Bold type, one idea a slide.\n1. Cover: OLD WAY vs NEW WAY: ___ (one highlighted word)\n2. OLD: ___ / NEW: ___\n3. OLD: ___ / NEW: ___\n4. OLD: ___ / NEW: ___\n5. The one you can change tomorrow\n6. Save this.' },
  { name: "Don't vs do", kind: 'reel', format: 'Reel', ending: 'Screenshot it.',
    script: 'WHERE: a desk, with two sticky notes or a phone screen.\nFIXED HEADLINE: Don\'t do this. Do this.   About 25s.\n1. 0-3s. Hold up the DON\'T note. Say what most people do.\n2. 3-10s. Say why it doesn\'t work, in your experience.\n3. 10-20s. Swap to the DO note. Read the better way.\n4. 20-25s. Say: "Screenshot it."' },
  { name: 'Text over B-roll', kind: 'reel', format: 'Reel', ending: 'Save this for later.',
    script: 'B-ROLL ONLY: your best clips, no talking.\nCENTERED TEXT, whole video: one line that promises the payoff.\n7 to 10s, loops. The details go in the caption.' },
  { name: 'Whiteboard reveal', kind: 'reel', format: 'Reel', ending: 'What would you add?',
    script: 'WHERE: whiteboard or paper flaps over each line.\nFIXED HEADLINE: the number or outcome you reveal at the end.   About 35s.\n1. 0-3s. Say the hook with the board covered.\n2. 3-25s. Lift one flap at a time, one line each.\n3. 25-32s. Last flap: the answer.\n4. 32-35s. Say: "What would you add?"' },
  { name: 'Bold claim cards', kind: 'carousel', format: 'Carousel', ending: 'Save this.',
    script: 'NO FILMING. Carousel, 5 slides. Cover = your photo + a 2 to 3 line claim with one highlighted word or number.\n1. Claim\n2. Why, in your experience\n3. What to do instead\n4. The exact words or steps\n5. Save this.' },
  { name: 'Numbered series (part N)', kind: 'reel', format: 'Reel', ending: 'Follow for part ___.',
    script: 'WHERE: same spot every episode so people know the series.\nFIXED HEADLINE: ___ Part N\n1. 0-3s. Say: "Part N of ___."\n2. One tip, one example.\n3. End: "Follow for part N+1."' },
];
