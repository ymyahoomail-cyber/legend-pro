import React, { useState } from 'react';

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

export function buildNewsUrl(symbol: string): string {
  const clean = symbol.replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE)$/i, '').trim().toUpperCase();
  return `https://news.google.com/search?q=${encodeURIComponent(`${clean} NSE share news`)}&hl=en-IN&gl=IN&ceid=IN:en`;
}

export const NewsDot: React.FC<NewsDotProps> = ({ symbol, size = 9 }) => {
  const [level] = useState<RiskLevel>('green');

  const cleanSym = symbol.replace(/\.(NS|BO)$/i, '').replace(/-(EQ|BE)$/i, '').trim().toUpperCase();
  const newsUrl = buildNewsUrl(cleanSym);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.open(newsUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', marginLeft: 5 }}>
      <button
        type="button"
        onClick={handleClick}
        title={`${cleanSym} News`}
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
    </span>
  );
};

export default NewsDot;
