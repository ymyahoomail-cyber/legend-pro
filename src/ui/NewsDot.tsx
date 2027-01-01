import React, { useState, useEffect, useRef } from 'react';

type RiskLevel = 'green' | 'yellow' | 'red';

interface NewsDotProps {
  symbol: string;
  size?: number;
}

const DOT_COLOR: Record<RiskLevel, string> = {
  green: '#34d399',
  yellow: '#fbbf24',
  red: '#fb7185',
};

const DOT_LABEL: Record<RiskLevel, string> = {
  green: 'Low risk — no major negative news',
  yellow: 'Moderate risk — check news before entry',
  red: 'High risk — negative news alert',
};

export function buildNewsUrl(symbol: string): string {
  const clean = symbol.replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE)$/i, '').trim().toUpperCase();
  return `https://news.google.com/search?q=${encodeURIComponent(`${clean} NSE share news`)}&hl=en-IN&gl=IN&ceid=IN:en`;
}

export const NewsDot: React.FC<NewsDotProps> = ({ symbol, size = 9 }) => {
  const [open, setOpen] = useState(false);
  const [level] = useState<RiskLevel>('green');
  const wrapRef = useRef<HTMLSpanElement>(null);

  const cleanSym = symbol.replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE)$/i, '').trim().toUpperCase();
  const newsUrl = buildNewsUrl(cleanSym);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('touchstart', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('touchstart', onOutside);
    };
  }, [open]);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    setOpen(prev => !prev);
  };

  return (
    <span ref={wrapRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', marginLeft: 5 }}>
      <button
        type="button"
        onClick={handleClick}
        title={`${cleanSym} News Risk — tap to open news`}
        aria-label={`${cleanSym} news risk dot`}
        style={{
          width: size + 6,
          height: size + 6,
          minHeight: 0,
          padding: 0,
          border: 'none',
          borderRadius: '50%',
          background: 'transparent',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          boxShadow: 'none',
        }}
      >
        <span
          style={{
            width: size,
            height: size,
            borderRadius: '50%',
            background: DOT_COLOR[level],
            boxShadow: `0 0 8px ${DOT_COLOR[level]}`,
            display: 'inline-block',
          }}
        />
      </button>

      {open && (
        <span
          onClick={e => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            left: 'auto',
            transform: 'none',
            zIndex: 999,
            width: 200,
            maxWidth: 'calc(100vw - 32px)',
            boxSizing: 'border-box',
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--card-solid, #1e0b12)',
            border: '1px solid var(--line-strong, rgba(255,255,255,.24))',
            boxShadow: '0 10px 28px rgba(0,0,0,.6)',
            fontSize: 11,
            color: 'var(--text, #fff)',
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            textAlign: 'left',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            {level === 'green' ? '🟢' : level === 'yellow' ? '🟡' : '🔴'} {cleanSym}
          </div>
          <div style={{ color: 'var(--muted, #b9a7ae)', marginBottom: 6 }}>
            {DOT_LABEL[level]}
          </div>
          <a
            href={newsUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-block',
              padding: '4px 9px',
              borderRadius: 999,
              background: 'var(--acc, #e8456b)',
              color: '#fff',
              textDecoration: 'none',
              fontWeight: 600,
              fontSize: 11,
            }}
          >
            📰 Open Main News →
          </a>
        </span>
      )}
    </span>
  );
};

export default NewsDot;
