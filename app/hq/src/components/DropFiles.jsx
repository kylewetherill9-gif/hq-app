import { useEffect, useRef, useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { hasFiles, mediaOnly } from '../lib/upload.js';

// Drop a photo or video from the Mac anywhere in HQ: the New post window opens with it (on a Planner day, for that day).
// An open post's sheet and the cover picker take their own drops first. Without this, a file dropped beside those
// replaced the whole window with that file.
const LAYER = '.pvw, .sheet, .dlg, .sb-view, .ppost, .tp, .sp-zoom, .screening';
const today = () => new Date().toLocaleDateString('en-CA');
export default function DropFiles({ adding, onFiles }) {
  const [over, setOver] = useState(null); // { day, no: why it can't land here }
  const toast = useToast();
  const now = useRef({}); now.current = { adding, onFiles, toast };
  useEffect(() => {
    let t = 0;
    const hide = () => { clearTimeout(t); setOver(null); };
    const dayAt = (e) => { const d = !now.current.adding && e.target.closest?.('[data-day]')?.dataset.day; return d && d >= today() ? d : null; };
    const blocked = () => !now.current.adding && document.querySelector(LAYER);
    const move = (e) => {
      if (!hasFiles(e)) return;
      if (e.defaultPrevented) return hide(); // something on the page takes it
      e.preventDefault();
      const layer = blocked(), day = layer ? null : dayAt(e);
      const no = layer && (layer.matches('.pvw') ? 'To add files to this post, open Edit post' : layer.matches('.sheet') ? 'Drop it on the post to add it' : 'Close this first, then drop the file');
      e.dataTransfer.dropEffect = no ? 'none' : 'copy'; // with none, letting go does nothing
      setOver((o) => (o && o.day === day && o.no === no ? o : { day, no }));
      clearTimeout(t); t = setTimeout(hide, 700); // it left the window: no more of these
    };
    const drop = (e) => {
      hide();
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (blocked()) return;
      const files = mediaOnly(e.dataTransfer.files);
      if (!files.length) return now.current.toast('HQ takes photos and videos', 'err');
      now.current.onFiles(files, dayAt(e));
    };
    window.addEventListener('dragover', move);
    window.addEventListener('drop', drop);
    return () => { clearTimeout(t); window.removeEventListener('dragover', move); window.removeEventListener('drop', drop); };
  }, []);
  if (!over) return null;
  return (
    <div className="dropper" aria-hidden="true">
      <div><Icon name={over.no ? 'Info' : 'ImagePlus'} size={24} /><b>{over.no || (adding ? 'Drop to add it' : 'Drop to make a new post')}</b>
        {over.day && <span>For {new Date(`${over.day}T12:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>}</div>
    </div>
  );
}
