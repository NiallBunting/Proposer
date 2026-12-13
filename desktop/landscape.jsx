import React from 'react'

// Original panoramic covers, drawn in the same space at every window size.
export default function Landscape({ theme }) {
  const i = theme % 3
  const [sky, light, sun, far, mid, front, ink] = [
    ['#6259ad', '#f39f91', '#ffe6bc', '#b1749c', '#704f87', '#373265', '#211f44'],
    ['#286d81', '#9cdaba', '#ffefbd', '#54999a', '#357b80', '#1c525f', '#113347'],
    ['#a3524f', '#ffb764', '#fff1b7', '#c77053', '#96494a', '#602f41', '#35233b']
  ][i]
  const name = 'sky' + theme
  const forest = (count, scale, color, base) =>
    Array.from({ length: count }, (_, j) => {
      const x = (360 * j) / count
      const h = scale * (0.45 + 0.5 * Math.sin(j * 312.4) ** 2)
      const y = base + 12 * Math.sin(x * 0.016 - 1) + 6 * Math.sin(x * 0.041)
      return (
        <path
          key={j}
          fill={color}
          transform={'translate(' + x + ' ' + y + ') scale(' + h / 30 + ')'}
          d="M0 -30l4 11h-2l5 9H4l5 10H-9l5-10h-3l5-9h-2Z"
        />
      )
    })
  return (
    <svg viewBox="0 0 360 100" preserveAspectRatio="xMidYMid slice" className="art" aria-hidden="true">
      <defs>
        <linearGradient id={name} x2="0" y2="1">
          <stop stopColor={sky} />
          <stop offset=".79" stopColor={light} />
        </linearGradient>
      </defs>
      <rect width="360" height="100" fill={'url(#' + name + ')'} />
      <circle cx={[238, 150, 256][i]} cy={41} r={23} fill={sun} />
      <g fill={sun} opacity=".34">
        <path d="M31 30h95l-35-3-10-3-21 4zm160 11h89l-29-3-24 1zm-85 7h51l-30-3z" />
      </g>
      <path
        fill={far}
        d="M0 47L44 29 62 39 92 23 142 55 160 50 195 62 211 51 224 55 270 30 310 52 360 24V100H0Z"
      />
      <path fill={mid} d="M0 47L47 54 94 36 132 58 172 68 219 66 265 59 324 37 360 52V100H0Z" />
      {i === 0 && (
        <>
          <path fill={front} d="M0 45L60 52 112 27 135 46 147 49 182 71 228 80H0Z" />
          <path fill="#d89ead" d="M78 45L112 27 135 46 112 35 113 42 106 38 99 44 101 37Z" />
          <path fill={light} opacity=".67" d="M0 72h360v28H0Z" />
          <path fill={sun} opacity=".75" d="M211 75h48l-42 2zm5 6h22l-16 2zm-18 7h38l-24 2z" />
          <path fill={front} d="M360 43l-64 12-42 18-27 5h133Z" />
          <path fill={ink} d="M0 55l60 7 58 15 71 15 23 8H0zm360 10-51 9-84 26h135Z" />
          <g stroke={ink} fill="none">
            <path d="M168 31q5-1 8 3 2-5 8-5m6-8q3 0 5 2 2-4 5-4" />
          </g>
        </>
      )}
      {i === 1 && (
        <>
          <path fill={front} d="M0 49Q60 38 150 79Q265 51 360 54V100H0Z" />
          {forest(68, 26, front, 65)}
          <path fill={ink} d="M0 70Q89 60 154 86T360 53V100H0Z" />
          {forest(42, 46, ink, 86)}
          <path fill={ink} d="M0 70Q155 116 360 72V100H0Z" />
        </>
      )}
      {i === 2 && (
        <>
          {Array.from({ length: 33 }, (_, j) => (
            <rect
              key={j}
              fill={front}
              x={j * 11}
              y={48 + Math.sin(j * 23) ** 2 * 27}
              width="13"
              height="60"
            />
          ))}
          <path
            fill={ink}
            d="M0 67h40V50h12V38h3v12h6v27h25V63h23V45l9-15 9 15v20h21v17h16V65h24v17h38V67h31v10h14V53h15V38l7-16 7 16v29h25V48h20v24h15v28H0Z"
          />
          {Array.from({ length: 55 }, (_, j) => (
            <rect
              key={j}
              x={j * 6.5}
              y={86 + Math.sin(j) * 5}
              width="2"
              height="3"
              fill={light}
              opacity={j % 3 ? 0.7 : 0}
            />
          ))}
          <path fill={sun} d="M116 48h4v8h-4zm175-6h4v8h-4zm-240 16h3v6h-3z" />
        </>
      )}
    </svg>
  )
}
