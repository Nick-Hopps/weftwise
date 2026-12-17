/* 复用已确认的三种卡片插图，图案仅作装饰。 */
export function ReadingArt({ type }: { type: number }) {
  const seq = Array.from({ length: 19 }, (_, i) => i);
  return (
    <svg
      viewBox="0 0 160 116"
      className="resume-art"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth=".95"
    >
      {type === 0 ? (
        seq.map((i) => (
          <path
            key={i}
            d={`M0 ${72 + i * 1.6} C 54 ${105 - i * 4}, 45 ${-27 + i * 3.3}, 91 ${32 + i * 3} S 143 ${95 - i * 4.5}, 178 ${25 + i * 2.2}`}
            opacity={0.28 + i * 0.035}
          />
        ))
      ) : type === 1 ? (
        <g transform="translate(90 57) scale(.88)">
          {[34, 17, 0, -17, -34].map((y, i) => (
            <g key={y} transform={'translate(0 ' + y + ')'}>
              <path fill="rgb(var(--color-bg-surface))" d="M-60 0L0 -27L60 0L0 27Z" />
              <path opacity={0.12 + i * 0.04} fill="currentColor" d="M-60 0L0 -27L60 0L0 27Z" />
              {seq.slice(1, 6).map((n) => (
                <path
                  key={n}
                  strokeWidth=".55"
                  opacity=".5"
                  d={`M${n * 10 - 60} ${-n * 4.5}l60 27 M${60 - 10 * n} ${-n * 4.5}l-60 27`}
                />
              ))}
            </g>
          ))}
        </g>
      ) : (
        <g transform="translate(90 60) rotate(-22)">
          {seq.slice(0, 13).map((i) => (
            <ellipse
              key={i}
              cx={i * 2 - 10}
              cy={i - 6}
              rx={60 - i * 4.4}
              ry={39 - i * 2.9}
              transform={'rotate(' + i * 3 + ')'}
              opacity={0.42 + i * 0.034}
            />
          ))}
          <path d="M-64 -28 L-27 8 L-10 -13 L0 8 L9 1 L14 7" strokeWidth="1.5" />
          {[
            [-64, -28],
            [-27, 8],
            [-10, -13],
            [0, 8],
            [9, 1],
            [14, 7],
          ].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="2.6" fill="currentColor" />
          ))}
        </g>
      )}
    </svg>
  );
}
