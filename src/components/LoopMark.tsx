import { useId } from 'react';

type LoopMarkProps = { className?: string; title?: string };

export default function LoopMark({ className, title }: LoopMarkProps) {
  const uid = useId().replace(/:/g, '');
  const body = `loopmark-body-${uid}`;
  const tail = `loopmark-tail-${uid}`;
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={body} x1="8" y1="28" x2="24" y2="4" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F2A65A" />
          <stop offset="1" stopColor="#E05A47" />
        </linearGradient>
        <linearGradient id={tail} x1="24.99" y1="20.38" x2="25.51" y2="12.91" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F2A65A" />
          <stop offset="1" stopColor="#F7C98F" />
        </linearGradient>
      </defs>
      <path d="M22.69 8.57 A10 10 0 1 0 24.99 20.38" stroke={`url(#${body})`} strokeWidth="4.4" strokeLinecap="round" />
      <path d="M24.99 20.38 A10 10 0 0 0 25.95 17.05" stroke={`url(#${tail})`} strokeWidth="3.1" strokeLinecap="round" />
      <path d="M25.95 17.05 A10 10 0 0 0 25.51 12.91" stroke="#F7C98F" strokeWidth="1.6" strokeLinecap="round" />
      <g transform="translate(23.59 9.37) rotate(42)">
        <path d="M-4.6 0 C-4.6 -3.4 1.2 -3.9 4.4 -1.1 L2.2 0 L4.4 1.1 C1.2 3.9 -4.6 3.4 -4.6 0Z" fill="#E05A47" />
        <circle cx="0.2" cy="-1.55" r="0.95" fill="#FFF7EA" />
        <circle cx="0.45" cy="-1.6" r="0.48" fill="#17130F" />
      </g>
    </svg>
  );
}
