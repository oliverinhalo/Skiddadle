const NAME = [...'Skiddadle'];

/** The name, skidding: each letter a little more squashed than the last. */
export function Wordmark() {
  return (
    <h1 className="wordmark" aria-label="Skiddadle">
      {NAME.map((c, i) => (
        <span key={i} aria-hidden="true" style={{ '--i': i, fontStretch: `${Math.round(125 - (63 * i) / (NAME.length - 1))}%` } as React.CSSProperties}>{c}</span>
      ))}
    </h1>
  );
}
