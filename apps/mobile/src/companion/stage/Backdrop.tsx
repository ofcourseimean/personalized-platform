import { memo } from 'react'

// A rosette made from repeated lace stitches, two strings of pearls and glass drops.
export const Backdrop = memo(function Backdrop() {
  return (
    <div className="rose-art" aria-hidden="true">
      <div className="rose-halo" />
      <svg className="rose-lace" viewBox="-240 -240 480 480" fill="none">
        <defs>
          <path
            id="stitch"
            d="M-13 -186Q-15 -208 0 -212Q15 -208 13 -186Q0 -184 -13 -186M-9 -188Q-8 -201 0 -208Q8 -201 9 -188Q-7 -178 -6 -195Q-3 -203 0 -190Q3 -203 6 -195Q7 -178 -9 -188M0 -212V-223M-3 -217L0 -221L3 -217L0 -213Z"
          />
        </defs>
        <g stroke="currentColor" strokeWidth=".75">
          {Array.from({ length: 48 }, (_, i) => (
            <use key={i} href="#stitch" transform={'rotate(' + i * 7.5 + ')'} />
          ))}
          <circle r="172" />
          <circle r="177" strokeWidth="3" strokeDasharray=".2 6" strokeLinecap="round" />
          <circle r="182" />
          <circle r="210" />
          <circle r="228" strokeDasharray="1 3" />
        </g>
      </svg>
      {[false, true].map((right) => (
        <svg
          key={String(right)}
          viewBox="0 0 180 460"
          className={'rose-chain' + (right ? ' reverse' : '')}
          fill="none"
        >
          <defs>
            <linearGradient id={right ? 'rPearl' : 'lPearl'} x2="1" y2=".65">
              <stop stopColor="#63384f" />
              <stop offset=".4" stopColor="#fff1e4" />
              <stop offset=".65" stopColor="#ce86a3" />
              <stop offset="1" stopColor="#512e46" />
            </linearGradient>
          </defs>
          <g stroke="#ffdfdd">
            <path d="M-20 36 Q56 132 180 -18M-12 65 Q35 209 158 -10" strokeWidth=".7" />
            <path
              d="M-20 46 Q52 177 174 -15"
              strokeWidth="4"
              strokeDasharray=".1 7"
              strokeLinecap="round"
            />
            <path d="M35 -4V218 M60 -4V128 M14 -4V302" strokeWidth=".75" strokeDasharray="2 2" />
            {[
              [35, 218, 1],
              [60, 128, 0.65],
              [14, 302, 0.6],
            ].map(([x, y, s]) => (
              <g
                key={x}
                transform={'translate(' + x + ' ' + y + ') scale(' + s + ')'}
                fill={right ? 'url(#rPearl)' : 'url(#lPearl)'}
              >
                <circle r="4" />
                <path d="M0 5L8 24 0 37 -8 24Z M0 8V35" strokeWidth=".8" />
                <circle cy="43" r="2.5" />
              </g>
            ))}
          </g>
          <path d="M-14 340C62 221 -42 86 138 -12" stroke="#3d2033" strokeWidth="14" />
          <path
            d="M-14 340C62 221 -42 86 138 -12"
            stroke="#c9899e"
            strokeWidth=".9"
            strokeDasharray="2 1"
            transform="translate(4 0)"
          />
        </svg>
      ))}
      {Array.from({ length: 28 }, (_, i) => (
        <i
          key={i}
          style={{
            left: ((i * 37) % 100) + '%',
            top: ((i * 53) % 100) + '%',
            width: 4 + (i % 5) * 3 + 'px',
            animationDelay: -i * 0.72 + 's',
            animationDuration: 4 + (i % 7) + 's',
          }}
        />
      ))}
      <div className="rose-floor" />
    </div>
  )
})
