// Shown instead of a chart when there is nothing to plot. Never a broken or zero-filled chart.
export default function EmptyChart({ text = "No data for this view yet." }) {
  return (
    <div className="chart-empty" role="status">
      {text}
    </div>
  );
}
