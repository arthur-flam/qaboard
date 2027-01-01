import { useLayoutEffect, useRef, useState } from 'react';
import { tipPlace } from './regionLayout';

const NOTHING = [];

// Whose region it is and what's said of it, at the pointer's region. named: with its label first, where there are too many to write them all.
// also: other regions at the same place, that it hides
export const RegionTip = ({ region, box, labels, named = false, also = NOTHING, className = '' }) => {
  const tip = useRef(null);
  const [sizes, setSizes] = useState(null);
  // before it's painted: what it says changes with the region
  useLayoutEffect(() => {
    const { offsetWidth: width, offsetHeight: height, parentElement: { clientWidth, clientHeight } } = tip.current;
    if (![width, height, clientWidth, clientHeight].every((value, i) => value === sizes?.[i])) setSizes([width, height, clientWidth, clientHeight]);
  }, [region, sizes, named, also, className]);
  const [width, height, pane_width, pane_height] = sizes ?? [0, 0, 0, 0];
  return <div ref={tip} className={`qiv-outline-tip ${className}`} style={tipPlace(region, box, { width, height }, { width: pane_width, height: pane_height }, labels)}>
    {named && region.label && <div className="qiv-outline-named">{region.label}</div>}
    {region.layer && <div className="qiv-muted">{region.layer.label}{region.layer.owner && ` · ${region.layer.owner}`}</div>}
    {region.description && <div className="qiv-outline-description">{region.description}</div>}
    {also.map((other, i) => <div key={i} className="qiv-outline-also"><span className="qiv-swatch" style={{ background: other.color }} />{other.label ?? 'No label'}{other.layer && <span className="qiv-muted"> {other.layer.label}</span>}</div>)}
  </div>;
};
