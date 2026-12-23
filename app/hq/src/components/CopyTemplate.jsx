import { useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api } from '../lib/api.js';
import { houseSlug } from '../lib/config.js';

// "Copy this template" on a trending post, wherever one is shown (Home, Trending, an account lookup). HQ makes a card and
// Claude studies the real post: its words, layout, pacing and pictures, then writes the same idea for you
// (server/trendcopy.js). The card opens straight away and fills in as Claude works.
// post: the basics of a post that isn't in the Trending library (a keyword or account search).
export default function CopyTemplate({ code, post, note, client = houseSlug(), onOpen, className = 'btn sm', label = 'Copy this template' }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const go = async () => {
    setBusy(true);
    try {
      const it = await api('/api/trending/copy', { method: 'POST', body: { code, client, post, note } });
      toast(it.already ? 'You already copied this one. Here it is' : 'Claude is studying the post. The card fills in on its own');
      onOpen?.(it.id);
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  return (
    <button className={className} disabled={busy} onClick={go} title="Claude looks at the real post and writes the same idea for you">
      <Icon name={busy ? 'Loader' : 'Copy'} size={14} className={busy ? 'spin' : ''} />{busy ? 'Starting' : label}
    </button>
  );
}
