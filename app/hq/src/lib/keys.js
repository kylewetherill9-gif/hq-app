// How shortcuts and the file window are called on the computer you are looking at: ⌘K and Finder on a Mac, Ctrl K and
// Explorer on a PC. The shortcuts themselves answer to both keys (metaKey || ctrlKey).
const pc = /^Win/.test(navigator.platform);
export const keys = (s) => (pc ? s.replace(/⇧⌘/g, 'Ctrl Shift ').replace(/⇧/g, 'Shift ').replace(/⌘/g, 'Ctrl ').replace(/↩/g, 'Enter') : s);
export const FILES = pc ? 'Explorer' : 'Finder';
