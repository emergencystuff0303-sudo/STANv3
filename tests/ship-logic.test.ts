import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadPureShipHelpers() {
  const html = fs.readFileSync('index.html', 'utf8');
  const scriptMatch = html.match(/<script type="module" id="app-script">([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Expected app-script block in index.html');
  const src = scriptMatch[1];

  const extractBetween = (startMarker: string, endMarker: string) => {
    const start = src.indexOf(startMarker);
    const end = src.indexOf(endMarker, start);
    assert.ok(start !== -1 && end !== -1, `Could not find section ${startMarker}..${endMarker}`);
    return src.slice(start, end);
  };

  const specBlock = extractBetween('const SPEC = {', 'const HULL_STATIONS = runFitCheck();');
  const outlineStart = src.indexOf('function getWindowOutline2D(');
  const outlineEnd = src.indexOf('function shapeFromPoints(');
  const outlineBlock = src.slice(outlineStart, outlineEnd);

  const clipStart = src.indexOf('function clipTrianglesAgainstConvexPoly(');
  const clipEnd = src.indexOf('function buildLoftedHull(');
  const clipBlock = src.slice(clipStart, clipEnd);

  const colStart = src.indexOf('function resolveCircleAABB(');
  const colEnd = src.indexOf('function updatePlayer(');
  const colBlock = src.slice(colStart, colEnd);

  const sandbox: Record<string, unknown> = {
    console: {
      group: () => {},
      groupEnd: () => {},
      log: () => {},
    },
    Math,
    Number,
    Infinity,
  };

  const code = `
    ${specBlock}
    ${outlineBlock}
    ${clipBlock}
    ${colBlock}
    const HULL_STATIONS = runFitCheck();
    globalThis.__EXPORTS__ = {
      SPEC,
      HULL_STATIONS,
      hullCenterY,
      sampleHullStation,
      hullSurfacePoint,
      isPointInsideHull,
      zoneHalfWidthAt,
      checkZoneFit,
      runFitCheck,
      getWindowOutline2D,
      clipTrianglesAgainstConvexPoly,
      resolveCircleAABB,
    };
  `;

  vm.runInNewContext(code, sandbox);
  return sandbox.__EXPORTS__ as {
    SPEC: any;
    HULL_STATIONS: Array<{ z: number; w: number; h: number }>;
    hullCenterY: (z: number) => number;
    sampleHullStation: (z: number, stations: any[]) => { w: number; h: number; cy: number };
    hullSurfacePoint: (z: number, theta: number, stations: any[]) => { x: number; y: number; z: number };
    isPointInsideHull: (x: number, y: number, z: number, stations: any[], margin?: number) => boolean;
    zoneHalfWidthAt: (zone: any, z: number) => number;
    checkZoneFit: (zone: any, stations: any[], wallThickness: number) => any[];
    runFitCheck: () => Array<{ z: number; w: number; h: number }>;
    getWindowOutline2D: (shape: string, w: number, h: number, segs?: number) => Array<{ u: number; v: number }>;
    clipTrianglesAgainstConvexPoly: (tris: any[], poly: any[], proj: any, filter: any) => any[];
    resolveCircleAABB: (px: number, pz: number, r: number, col: any) => { x: number; z: number };
  };
}

test('FIT CHECK validates and widens hull so all interior zones pass with 0.30m walls', () => {
  const api = loadPureShipHelpers();
  const { SPEC, HULL_STATIONS, checkZoneFit } = api;

  assert.equal(checkZoneFit(SPEC.ZONES.COCKPIT, HULL_STATIONS, SPEC.WALL_THICKNESS_MIN).length, 0);
  assert.equal(checkZoneFit(SPEC.ZONES.MAIN_ROOM, HULL_STATIONS, SPEC.WALL_THICKNESS_MIN).length, 0);
  assert.equal(checkZoneFit(SPEC.ZONES.RAMP_AREA, HULL_STATIONS, SPEC.WALL_THICKNESS_MIN).length, 0);

  // Main cabin stations z=10..20 stay 5.0 x 4.0
  const z14 = HULL_STATIONS.find((s) => s.z === 14);
  assert.ok(z14);
  assert.equal(z14.w, 5.0);
  assert.equal(z14.h, 4.0);
});

test('Hull cross-section is symmetric left/right and flatter on bottom than top', () => {
  const api = loadPureShipHelpers();
  const { HULL_STATIONS, hullSurfacePoint, sampleHullStation } = api;

  const st = sampleHullStation(14, HULL_STATIONS);
  const top = hullSurfacePoint(14, 0, HULL_STATIONS);
  const bot = hullSurfacePoint(14, Math.PI, HULL_STATIONS);
  const right = hullSurfacePoint(14, Math.PI / 2, HULL_STATIONS);
  const left = hullSurfacePoint(14, (3 * Math.PI) / 2, HULL_STATIONS);

  assert.ok(Math.abs(top.x) < 1e-6);
  assert.ok(Math.abs(top.y - (st.cy + st.h * 0.5)) < 1e-6);
  assert.ok(Math.abs(bot.y - (st.cy - st.h * 0.5)) < 1e-6);
  assert.ok(Math.abs(right.x + left.x) < 1e-6);
  assert.ok(right.x > 2.5); // chine slightly widens side shoulder
});

test('makeWindow outline & hull triangle clipper removes interior region cleanly', () => {
  const api = loadPureShipHelpers();
  const { getWindowOutline2D, clipTrianglesAgainstConvexPoly } = api;

  const roundPts = getWindowOutline2D('round', 0.7, 0.7, 16);
  assert.equal(roundPts.length, 16);
  const angledPts = getWindowOutline2D('angled', 1.5, 0.74, 6);
  assert.equal(angledPts.length, 6);

  // Two triangles covering [-1,1]x[-1,1] in (z,y)
  const makeVert = (z: number, y: number) => ({
    pos: [-2, y, z],
    nrm: [-1, 0, 0],
    uv: [0, 0],
    col: [1, 1, 1],
  });
  const tris = [
    {
      pos: [makeVert(-1, -1).pos, makeVert(1, -1).pos, makeVert(1, 1).pos],
      nrm: [makeVert(-1, -1).nrm, makeVert(1, -1).nrm, makeVert(1, 1).nrm],
      uv: [makeVert(-1, -1).uv, makeVert(1, -1).uv, makeVert(1, 1).uv],
      col: [makeVert(-1, -1).col, makeVert(1, -1).col, makeVert(1, 1).col],
    },
    {
      pos: [makeVert(-1, -1).pos, makeVert(1, 1).pos, makeVert(-1, 1).pos],
      nrm: [makeVert(-1, -1).nrm, makeVert(1, 1).nrm, makeVert(-1, 1).nrm],
      uv: [makeVert(-1, -1).uv, makeVert(1, 1).uv, makeVert(-1, 1).uv],
      col: [makeVert(-1, -1).col, makeVert(1, 1).col, makeVert(-1, 1).col],
    },
  ];
  const hole = roundPts.map((p) => ({ u: p.u, v: p.v }));
  const clipped = clipTrianglesAgainstConvexPoly(
    tris,
    hole,
    (p: number[]) => ({ u: p[2], v: p[1] }),
    () => true
  );
  assert.ok(clipped.length > 2, 'Clipping a circle out of a quad produces surrounding triangles');
  // No triangle centroid should fall strictly inside the 0.35m radius circle
  for (const t of clipped) {
    const cz = (t.pos[0][2] + t.pos[1][2] + t.pos[2][2]) / 3;
    const cy = (t.pos[0][1] + t.pos[1][1] + t.pos[2][1]) / 3;
    assert.ok(Math.hypot(cz, cy) >= 0.31, `Unexpected triangle centroid inside cutout: (${cz}, ${cy})`);
  }
});

test('Capsule-vs-AABB collision blocks closed door and allows passage when open', () => {
  const api = loadPureShipHelpers();
  const { resolveCircleAABB } = api;

  const closedDoor = { minX: -0.5, maxX: 0.5, minZ: 8.04, maxZ: 8.26, active: true };
  const blocked = resolveCircleAABB(0, 8.45, 0.36, closedDoor);
  assert.ok(blocked.z >= 8.26 + 0.36 - 1e-5, 'Player capsule should be pushed out of closed door');

  const openDoor = { ...closedDoor, active: false };
  const passed = resolveCircleAABB(0, 8.15, 0.36, openDoor);
  assert.equal(passed.z, 8.15);
});
