import { useLayoutEffect, useRef } from 'react';

const NAME = [...'Skiddadle'];

/** The name, skidding: each letter a little more squashed than the last. Always fills its line. */
export function Wordmark() {
  const el = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const h = el.current!;
    const fit = () => {
      h.style.fontSize = '100px';
      h.classList.add('measuring');
      const letters = [...h.children].reduce((sum, c) => sum + (c as HTMLElement).getBoundingClientRect().width, 0);
      h.classList.remove('measuring');
      // A sliver of slack keeps the last letter on the line.
      h.style.fontSize = `${Math.floor((99 * h.clientWidth) / letters)}px`;
    };
    const watch = new ResizeObserver(fit);
    watch.observe(h.parentElement!);
    void document.fonts.ready.then(fit);
    fit();
    return () => watch.disconnect();
  }, []);
  return (
    <h1 ref={el} className="wordmark" aria-label="Skiddadle">
      {NAME.map((c, i) => (
        <span key={i} aria-hidden="true" style={{ '--i': i, fontStretch: `${Math.round(125 - (63 * i) / (NAME.length - 1))}%` } as React.CSSProperties}>{c}</span>
      ))}
    </h1>
  );
}
