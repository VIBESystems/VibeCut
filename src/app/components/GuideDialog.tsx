import { useMemo, useState, type ReactNode } from 'react';
import manual from '../../../docs/MANUALE-UTENTE.md?raw';

/**
 * Guida in linea: mostra docs/MANUALE-UTENTE.md (incluso nella build, nessun caricamento
 * dal server). Interprete Markdown minimo per il sottoinsieme usato nel manuale:
 * titoli, paragrafi, elenchi, tabelle, **grassetto**, *corsivo*, `codice`, separatori.
 */
interface Section {
  title: string;
  blocks: ReactNode[];
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith('**')) out.push(<b key={k}>{t.slice(2, -2)}</b>);
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else out.push(<i key={k}>{t.slice(1, -1)}</i>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function parse(md: string): { intro: ReactNode[]; sections: Section[] } {
  const lines = md.split('\n');
  const intro: ReactNode[] = [];
  const sections: Section[] = [];
  let target = intro;
  let i = 0;
  let n = 0;
  const key = () => `b${n++}`;
  while (i < lines.length) {
    const l = lines[i];
    if (/^# /.test(l) || /^---\s*$/.test(l) || !l.trim()) {
      i++;
      continue;
    }
    if (/^## /.test(l)) {
      const s: Section = { title: l.slice(3).trim(), blocks: [] };
      sections.push(s);
      target = s.blocks;
      i++;
      continue;
    }
    if (/^### /.test(l)) {
      target.push(<h4 key={key()}>{inline(l.slice(4), key())}</h4>);
      i++;
      continue;
    }
    if (/^\|/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) {
        if (!/^\|[\s|:-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      const [head, ...body] = rows;
      const k = key();
      target.push(
        <table key={k} className="mini guide-table">
          <thead>
            <tr>{head.map((c, j) => <th key={j}>{inline(c, `${k}h${j}`)}</th>)}</tr>
          </thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}>{r.map((c, j) => <td key={j}>{inline(c, `${k}${ri}-${j}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    const listRe = /^(\s*)(-|\d+\.)\s+/;
    if (listRe.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: { text: string; sub: string[] }[] = [];
      while (i < lines.length && (listRe.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        const m = lines[i].match(listRe);
        if (m && m[1].length === 0) items.push({ text: lines[i].slice(m[0].length), sub: [] });
        else if (m && items.length) items[items.length - 1].sub.push(lines[i].slice(m[0].length));
        else if (items.length) {
          const it = items[items.length - 1];
          if (it.sub.length) it.sub[it.sub.length - 1] += ' ' + lines[i].trim();
          else it.text += ' ' + lines[i].trim();
        }
        i++;
      }
      const k = key();
      const li = items.map((it, j) => (
        <li key={j}>
          {inline(it.text, `${k}${j}`)}
          {it.sub.length > 0 && <ul>{it.sub.map((s, si) => <li key={si}>{inline(s, `${k}${j}s${si}`)}</li>)}</ul>}
        </li>
      ));
      target.push(ordered ? <ol key={k}>{li}</ol> : <ul key={k}>{li}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#|\||\s*-\s|\s*\d+\.\s|---)/.test(lines[i])) para.push(lines[i++].trim());
    const k = key();
    target.push(<p key={k}>{inline(para.join(' '), k)}</p>);
  }
  return { intro, sections };
}

export function GuideDialog({ onClose }: { onClose: () => void }) {
  const doc = useMemo(() => parse(manual), []);
  const [cur, setCur] = useState(0);
  const s = doc.sections[cur];
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal guide" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
        <div className="guide-head">
          <h2 id="guide-title">Guida di VibeCut</h2>
          <button onClick={onClose} aria-label="Chiudi la guida">
            Chiudi
          </button>
        </div>
        <div className="guide-body">
          <nav className="guide-toc" aria-label="Capitoli">
            {doc.sections.map((x, i) => (
              <button key={i} className={i === cur ? 'on' : ''} onClick={() => setCur(i)}>
                {x.title}
              </button>
            ))}
          </nav>
          <article className="guide-text">
            {cur === 0 && doc.intro}
            <h3>{s.title}</h3>
            {s.blocks}
            <div className="guide-nav">
              <button disabled={cur === 0} onClick={() => setCur(cur - 1)}>
                ← {cur > 0 ? doc.sections[cur - 1].title : ''}
              </button>
              <button disabled={cur === doc.sections.length - 1} onClick={() => setCur(cur + 1)}>
                {cur < doc.sections.length - 1 ? doc.sections[cur + 1].title : ''} →
              </button>
            </div>
          </article>
        </div>
      </div>
    </div>
  );
}
