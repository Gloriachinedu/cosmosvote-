import React from 'react';

const spinnerStyle: React.CSSProperties = {
  display: 'inline-block',
  width: '1em',
  height: '1em',
  border: '2px solid currentColor',
  borderTopColor: 'transparent',
  borderRadius: '50%',
  verticalAlign: 'middle',
};

export function Spinner({ size = '1em', color = 'currentColor' }: { size?: string; color?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className="motion-spinner"
      style={{ ...spinnerStyle, width: size, height: size, color }}
    />
  );
}
