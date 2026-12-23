import { useEffect, useRef, useState } from 'react';
import { Icon, useToast, useDialog, CopyBtn, why } from './ui.jsx';
import { PLATFORM, countFor, cookLocked } from '../lib/platforms.js';
import { api, thumbSrc } from '../lib/api.js';
import { appName, houseName, houseShort, cfg } from '../lib/config.js';
import { fullCaption } from '../lib/rules.js';

// One tab per account this post goes to (meta.accounts, else every platform in the client's package):
// a live preview of how it will look + that platform's caption.
export default function PlatformPanel({ item, client, onSaved, settings }) {
  const picked = (item.meta?.accounts || []).filter((p) => PLATFORM[p]);
  const platforms = picked.length ? picked : client?.platforms?.length ? client.platforms : ['instagram'];
  const [tab, setTab] = useState(platforms[0]);
  const [caps, setCaps] = useState(item.captions || {});
  const [ask, setAsk] = useState('');
  const dirty = useRef(false);
  const mine = useRef({}); // captions typed here and not saved yet: only these go over what the post has now
  const gone = useRef({}); // the text of a save on its way: what HQ will have by the time the next one arrives
  const latest = useRef(item);
  latest.current = item;
  const [saved, setSaved] = useState(0);
  const t = useRef();
  const toast = useToast();
  const dialog = useDialog();
  const capsOf = (i) => ({ ...(i.captions || {}), instagram: i.captions?.instagram ?? i.caption ?? '' });
  useEffect(() => { if (!dirty.current) setCaps(capsOf(item)); }, [item.captions, item.caption, saved]);
  useEffect(() => { if (!platforms.includes(tab)) setTab(platforms[0]); }, [client?.slug, platforms.join()]);

  // Accounts that had the same words: once one is changed, the others are offered the change, and then follow along for
  // as long as they still say the same.
  const first = useRef({}), follow = useRef({}); // tab -> its words before the first change; tab -> accounts that follow it
  const old = first.current[tab]?.trim(), nowHas = (p) => (caps[p] || '').trim();
  const behind = old && nowHas(tab) !== old ? platforms.filter((p) => p !== tab && nowHas(p) === old && !(cookLocked(item) && item.meta.cook.platforms?.includes(p))) : [];
  const edit = (v, also = (follow.current[tab] || []).filter((p) => nowHas(p) === nowHas(tab))) => {
    first.current[tab] ??= caps[tab] || '';
    follow.current[tab] = also;
    const all = Object.fromEntries([tab, ...also].map((p) => [p, v]));
    setCaps({ ...caps, ...all });
    Object.assign(mine.current, all);
    dirty.current = true;
    clearTimeout(t.current);
    t.current = setTimeout(async () => {
      const sent = { ...mine.current }, captionsWas = { ...capsOf(latest.current), ...gone.current };
      Object.assign(gone.current, sent);
      await api(`/api/items/${item.id}`, { method: 'PATCH', body: { captions: { ...capsOf(latest.current), ...sent }, captionsWas } }).catch((e) => toast(e.message, 'err'));
      await onSaved?.();
      for (const p of Object.keys(sent)) { if (gone.current[p] === sent[p]) delete gone.current[p]; if (mine.current[p] === sent[p]) delete mine.current[p]; }
      if (Object.keys(mine.current).length) return; // typed more meanwhile: that save is on its way
      dirty.current = false;
      setSaved((n) => n + 1);
    }, 600);
  };
  const write = async (only) => {
    try { await api(`/api/items/${item.id}/captions`, { method: 'POST', body: { ask, only } }); setAsk(''); toast('Claude is writing…'); }
    catch (e) { toast(e.message, 'err'); }
  };
  // Copy = the full caption: this tab's text, the space's sign-off, the hashtags, UTM tags on own links.
  const copyText = () => fullCaption({ ...item, captions: caps }, tab, settings || {});

  const P = PLATFORM[tab];
  const text = caps[tab] || '';
  const sent = cookLocked(item) && !!item.meta.cook.platforms?.includes(tab); // Cook has these words already
  const n = countFor(tab, text);
  const over = n > P.limit;
  const done = platforms.filter((p) => (caps[p] || '').trim()).length;
  const missing = platforms.filter((p) => !(caps[p] || '').trim());

  return (
    <div className="pp">
      <div className="pp-tabs">
        {platforms.map((p) => (
          <button key={p} className={tab === p ? 'on' : ''} style={{ '--c': PLATFORM[p].color }} onClick={() => setTab(p)}>
            <Icon name={PLATFORM[p].icon} size={16} /><span>{PLATFORM[p].label}</span>
            <i className={(caps[p] || '').trim() ? 'ok' : ''} />
          </button>
        ))}
        <span className="grow" />
        <span className="faint" style={{ fontSize: 12 }}>{done}/{platforms.length} written</span>
      </div>

      {!sent && <div className="pp-write">
        <Icon name="PenLine" size={16} color="var(--text-3)" />
        <input className="input" placeholder={item.writing ? 'Claude is writing' : 'Note for Claude, like “shorter” or “lead with the offer”'} value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && write(missing.length ? missing : [tab])} disabled={item.writing} />
        {item.writing ? <button className="btn sm" disabled><Icon name="Loader" size={16} className="spin" />Claude is writing</button> : <>
          {missing.length > 0 && <button className="btn sm" onClick={() => write(missing)}>Write {missing.length === platforms.length ? 'all' : `${missing.length} missing`} with Claude</button>}
          {caps[tab]?.trim() && <button className="btn sm" title={`Replace the ${P.label} caption`} onClick={async () => (await dialog.confirm({ title: `Redo the ${P.label} caption?`, body: 'Claude writes a new version in place of this one.', ok: 'Redo' })) && write([tab])}><Icon name="RefreshCw" size={13} />Redo {P.label}</button>}
        </>}
      </div>}

      <div className="pp-body">
        <Preview platform={tab} item={item} client={client} text={text} />
        <div className="pp-edit">
          <div className="label">
            <Icon name={P.icon} size={13} />{P.label} caption
            <span className="counters"><span className={over ? 'over' : ''}>{n}/{P.limit}</span></span>
          </div>
          <textarea className={`textarea ${item.writing ? 'shimmer' : ''}`} value={text} onChange={(e) => edit(e.target.value)} rows={16}
            placeholder={item.writing ? '' : `${P.label} caption…`} disabled={item.writing} readOnly={sent} />
          {behind.length > 0 && !sent && (
            <div className="pp-same"><span className="grow">{behind.map((p) => PLATFORM[p].label).join(' and ')} still {behind.length > 1 ? 'have' : 'has'} the old words</span>
              <button className="btn sm" onClick={() => edit(text, behind)}>Change {behind.length > 1 ? 'them' : 'it'} too</button></div>
          )}
          {sent && <div className="faint" style={{ fontSize: 13, lineHeight: '18px', marginTop: 8 }}>These words are in Cook. Cancel the post there to change them.</div>}
          {tab === 'x' && <div className="xbar"><i style={{ width: `${Math.min(100, (n / 280) * 100)}%`, background: n > 280 ? 'var(--bad)' : n > 260 ? 'var(--warn)' : 'var(--accent)' }} /></div>}
          <div className="row" style={{ marginTop: 8 }}>
            <CopyBtn key={tab} size={13} get={copyText} {...why(!text && `Write the ${P.label} caption first`)}>Copy</CopyBtn>
            {tab !== 'instagram' && caps.instagram && !text && <button className="btn sm ghost" onClick={() => edit(caps.instagram)}>Start from Instagram</button>}
            {tab === 'linkedin' && caps.facebook && <button className="btn sm ghost" onClick={() => edit(caps.facebook.split('\n').filter((l) => !/🔗|https?:\/\//.test(l)).join('\n'))}>Use Facebook (no link)</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

function More({ text, lines = 2, prefix }) {
  const [open, setOpen] = useState(false);
  if (!text) return <span className="faint">No caption yet</span>;
  return (
    <span className={`more ${open ? 'open' : ''}`} style={{ '--l': lines }} onClick={() => setOpen(!open)}>
      {prefix}{text}
    </span>
  );
}

export function Preview({ platform, item, client, text }) {
  const m = item.media?.[0];
  const img = thumbSrc(m?.thumb || (item.media?.length ? item.meta?.cover : null));
  const name = client?.name || houseName();
  const handle = client?.instagram || name.toLowerCase().replace(/[^a-z]/g, '');
  const initials = name.split(' ').map((w) => w[0]).slice(0, 2).join('');
  const av = <span className="pv-av">{client?.avatar ? <img src={client.avatar} alt="" style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }} /> : initials}</span>;
  const media = (ratio) => (
    <div className="pv-media" style={{ aspectRatio: ratio }}>
      {img ? <img src={img} alt="" /> : <Icon name="Image" size={26} />}
      {item.kind === 'carousel' && item.media.length > 1 && <span className="pv-n">1/{item.media.length}</span>}
      {item.kind === 'reel' && <span className="pv-play"><Icon name="Play" size={18} /></span>}
    </div>
  );

  if (platform === 'instagram' || platform === 'tiktok' || platform === 'youtube' || platform === 'pinterest') {
    const vertical = platform !== 'instagram' || item.kind === 'reel';
    return (
      <div className={`pv pv-ig ${vertical && platform !== 'instagram' ? 'pv-vert' : ''}`}>
        <div className="pv-h">{av}<b>{handle}</b><Icon name="Ellipsis" size={16} style={{ marginLeft: 'auto' }} /></div>
        {media(vertical && platform !== 'instagram' ? '9/16' : '4/5')}
        {platform === 'instagram' && <div className="pv-act"><Icon name="Heart" size={20} /><Icon name="MessageCircle" size={20} /><Icon name="Send" size={20} /><Icon name="Bookmark" size={20} style={{ marginLeft: 'auto' }} /></div>}
        <div className="pv-cap"><More text={text} lines={2} prefix={<b>{handle} </b>} /></div>
      </div>
    );
  }
  if (platform === 'facebook') {
    return (
      <div className="pv pv-fb">
        <div className="pv-h">{av}<div><b>{name}</b><small>Just now · <Icon name="Globe" size={10} /></small></div></div>
        <div className="pv-cap"><More text={text} lines={4} /></div>
        {media('4/5')}
        <div className="pv-act fb"><span><Icon name="ThumbsUp" size={15} />Like</span><span><Icon name="MessageCircle" size={15} />Comment</span><span><Icon name="Share" size={15} />Share</span></div>
      </div>
    );
  }
  if (platform === 'google') { // a Google Business update: picture first, then the words
    return (
      <div className="pv pv-fb">
        <div className="pv-h">{av}<div><b>{name}</b><small>Update · just now</small></div></div>
        {media('4/3')}
        <div className="pv-cap"><More text={text} lines={4} /></div>
        <div className="pv-act fb"><span><Icon name="Share" size={15} />Share</span></div>
      </div>
    );
  }
  if (platform === 'linkedin' || platform === 'linkedin_page') {
    return (
      <div className="pv pv-li">
        <div className="pv-h">{av}<div><b>{name}</b><small>{platform === 'linkedin_page' ? 'Company page' : client?.brokerage || houseName()}</small><small>1h · <Icon name="Globe" size={10} /></small></div></div>
        <div className="pv-cap"><More text={text} lines={3} /></div>
        {media('4/5')}
        <div className="pv-act fb"><span><Icon name="ThumbsUp" size={15} />Like</span><span><Icon name="MessageCircle" size={15} />Comment</span><span><Icon name="Repeat2" size={15} />Repost</span></div>
      </div>
    );
  }
  // X and Threads
  const threads = platform === 'threads';
  return (
    <div className="pv pv-x">
      <div className="pv-xrow">
        {av}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="pv-h" style={{ padding: 0 }}><b>{threads ? handle : name}</b><small style={{ display: 'inline' }}>{threads ? 'now' : `@${handle} · now`}</small></div>
          <div className="pv-cap" style={{ padding: '2px 0 10px' }}>{text || <span className="faint">No caption yet</span>}</div>
          {media('16/10')}
          <div className="pv-act x">{threads
            ? <><Icon name="Heart" size={15} /><Icon name="MessageCircle" size={15} /><Icon name="Repeat2" size={15} /><Icon name="Send" size={15} /></>
            : <><Icon name="MessageCircle" size={15} /><Icon name="Repeat2" size={15} /><Icon name="Heart" size={15} /><Icon name="Bookmark" size={15} /></>}</div>
        </div>
      </div>
    </div>
  );
}
