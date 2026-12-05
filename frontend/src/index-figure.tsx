export function IndexFigure() {
  return (
    <div className="index-figure" aria-hidden="true">
      <div className="figure-grid">
        <div className="index-shelf">
          {[0, 1, 2].map((sheet) => (
            <div className={"index-sheet sheet-" + sheet} key={sheet}>
              <i />
              <i />
              <i />
            </div>
          ))}
        </div>
        <div className="index-paths">
          <i />
          <i />
          <i />
          <b />
        </div>
        <div className="index-map">
          <div className="index-orbit orbit-outer">
            <i />
            <i />
          </div>
          <div className="index-orbit orbit-inner">
            <i />
            <i />
          </div>
          <div className="index-center">
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
    </div>
  );
}
