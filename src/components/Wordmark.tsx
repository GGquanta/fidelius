const STAR =
  "M8 0l1.2 6.05L16 8l-6.8 1.95L8 16l-1.2-6.05L0 8l6.8-1.95Z";

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg className="wordmark-fx" viewBox="0 0 140 40" preserveAspectRatio="xMidYMid meet" aria-hidden>
        <path
          className="wordmark-wisp wordmark-wisp-a"
          d="M2 20 C 36 6, 90 5, 138 12"
        />
        <path
          className="wordmark-wisp wordmark-wisp-b"
          d="M18 16 C 52 8, 100 8, 132 14"
        />
        <path className="wordmark-spark spark-a" d={STAR} transform="translate(-4 4) scale(0.42)" />
        <path className="wordmark-spark spark-b" d={STAR} transform="translate(130 2) scale(0.32)" />
        <path className="wordmark-spark spark-c" d={STAR} transform="translate(118 12) scale(0.24)" />
      </svg>
      <span className="wordmark-name">Fidelius</span>
    </span>
  );
}
