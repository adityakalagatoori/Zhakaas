// A focusable data mark. The <title> gives the hover tooltip; aria-label gives screen readers the same text.
export default function Mark({ label, className = "", children, ...rest }) {
  return (
    <g className={`chart-mark ${className}`.trim()} tabIndex={0} role="img" aria-label={label} {...rest}>
      <title>{label}</title>
      {children}
    </g>
  );
}
