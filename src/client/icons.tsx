/** Line icons sized for the panel; they inherit the text colour. */
import * as React from 'react'

interface IconProps {
  size?: number
}

function svgProps(size: number): React.SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }
}

export function PulseIcon({ size = 14 }: IconProps): React.ReactElement {
  return (
    <svg {...svgProps(size)}>
      <path d="M1.5 8h2.2l1.6-4.2L8 12l1.7-5.4 1.2 1.4h3.6" />
    </svg>
  )
}

export function CloseIcon({ size = 13 }: IconProps): React.ReactElement {
  return (
    <svg {...svgProps(size)}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  )
}
