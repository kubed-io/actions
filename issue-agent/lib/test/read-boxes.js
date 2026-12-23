// Reads a body's boxes the way the box contract tells the decider to: the marker's boxes, and
// the last that many checkbox lines above it. Null with no marker.
module.exports = function readBoxes(body) {
  const m = body.match(/<!-- agent-boxes (\{.*\}) -->/);
  if (!m) return null;
  const { v, boxes } = JSON.parse(m[1]);
  const lines = body.slice(0, m.index).split('\n').filter((l) => /^- \[[ xX]\] /.test(l)).slice(-boxes.length);
  return { v, boxes, lines };
};
