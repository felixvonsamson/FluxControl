// Camera for the network view: zoom/pan gestures, zoom and pan limits, and the
// zoom-dependent sizing of board UI elements (labels, badges, switches).
// Shared by the game (main.js) and the tutorial (tutorial.js).
//
// Limits (ported from the iOS app's "fit means fit" camera):
//   - Zooming out stops at the zoom where the whole network fits on screen
//     with a margin.
//   - Panning is clamped to the network bounds plus that same screen margin,
//     so the network can never leave the view. An axis on which the network
//     fits entirely stays centred.

import { config } from './config.js';

const MAX_ZOOM = 10;
// The fit (and thus the zoom-out limit) never magnifies a tiny network beyond this.
const FIT_ZOOM_CAP = 4;

// Screen margin (px) around the network at fit (the zoom-out limit).
// Smaller on small screens so phones don't waste most of the board on padding.
function screenMargin(width, height) {
  return Math.max(40, Math.min(120, Math.min(width, height) * 0.15));
}

// Zoomed in, the network edge can be panned this far in from the screen edge
// (as a fraction of the screen size on that axis): far enough to bring the
// outermost buses clear of the UI panels.
const PAN_MARGIN_FRACTION = 0.4;

// ── Board element sizing ─────────────────────────────────────────
//
// Board geometry (node dots, b-node rings, line widths, flow particles) is
// drawn in world units, so between ELEMENT_MIN_ZOOM and ELEMENT_MAX_ZOOM it
// scales exactly with the grid. Outside that range it is held at its screen
// size, as in the iOS app (BoardMetrics.zoom): zoomed out, nodes stay
// visible instead of shrinking to dots; zoomed in, they stop growing and
// leave room between them. Both limits sit outside the usual desktop fit
// zooms, so the fitted view on desktop is unchanged.
const ELEMENT_MIN_ZOOM = 1;
const ELEMENT_MAX_ZOOM = 4;

/** Size of board geometry relative to the grid at `zoom` (1 = base size). */
export function elementScale(zoom) {
  return Math.max(ELEMENT_MIN_ZOOM, Math.min(ELEMENT_MAX_ZOOM, zoom)) / zoom;
}

// Labels, badges and switches are drawn at a fixed pixel size at normal
// zooms. Zoomed far out (phones, big networks) they shrink with the camera,
// down to a legibility floor, instead of dwarfing the nodes they label.
const UI_FULL_SIZE_ZOOM = 1;
const UI_MIN_SCALE = 0.6;

/** Screen-size factor (≤ 1) for labels, badges and switches at `zoom`. */
export function uiScale(zoom) {
  return Math.max(UI_MIN_SCALE, Math.min(1, zoom / UI_FULL_SIZE_ZOOM));
}

// Switch markers sit SWITCH_OFFSET (× the element scale) from their bus
// centre, so they keep their place relative to the bus as it resizes. Zoomed
// out, that distance would shrink below the switch's own pixel size and the
// switch would cover the bus; instead it is held at a fixed screen clearance
// beyond the bus edge (as on iOS, where switch placement is in screen space).
export const SWITCH_OFFSET = 15;
const SWITCH_CLEARANCE_PX = 18; // switch radius + its outline + a small gap

/** Distance (world units) from a bus centre to its switch markers. */
export function switchOffset(zoom) {
  const e = elementScale(zoom);
  const busEdge = config.sizes.ringRadiusOuter * e;
  return Math.max(SWITCH_OFFSET * e, busEdge + (SWITCH_CLEARANCE_PX * uiScale(zoom)) / zoom);
}

/**
 * Per-frame update for the current zoom: resize the board geometry, size the
 * UI elements, and place switches along their line (createNetwork stores
 * `_switchBus` and `_switchDir` on them).
 *
 * @param {object} state  { uiElements, setElementScale } from updateNetwork;
 *   `elementScale` is written back for phantom rings built later.
 */
export function updateBoardElements(world, state) {
  const zoom = world.scale.x;
  state.elementScale = elementScale(zoom);
  state.setElementScale?.(state.elementScale);

  const s = uiScale(zoom) / zoom;
  const offset = switchOffset(zoom);
  for (const el of state.uiElements) {
    if (el._hoverTarget !== undefined) {
      el._hoverScale += (el._hoverTarget - el._hoverScale) * 0.3;
      el.scale.set(s * el._hoverScale);
    } else {
      el.scale.set(s);
    }
    if (el._switchBus) {
      el.x = el._switchBus.x + el._switchDir.x * offset;
      el.y = el._switchBus.y + el._switchDir.y * offset;
    }
  }
}

/** Bounding box of a network's nodes, in world units. */
export function networkBounds(network) {
  const nodes = Object.values(network.nodes);
  const xs = nodes.map(n => n.x);
  const ys = nodes.map(n => n.y);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  };
}

/**
 * @param {import('pixi.js').Application} app
 * @param {import('pixi.js').Container} world  the zoomed/panned network container
 */
export function createCamera(app, world) {
  let bounds = null;

  function fitZoom() {
    const w = app.screen.width;
    const h = app.screen.height;
    const m = screenMargin(w, h);
    const netW = (bounds.maxX - bounds.minX) || 1;
    const netH = (bounds.maxY - bounds.minY) || 1;
    const z = Math.min((w - m * 2) / netW, (h - m * 2) / netH, FIT_ZOOM_CAP);
    return Math.max(z, 0.01);
  }

  function zoomLimits() {
    const min = fitZoom();
    return { min, max: Math.max(MAX_ZOOM, min) };
  }

  // Allowed range for the world offset on one axis: centred if the network
  // (plus fit margins) fits on screen. Zoomed in further, the network edge may
  // be dragged up to `panMargin` from the screen edge. That margin grows from
  // the fit margin as the network outgrows the screen, so the view gains
  // slack gradually instead of jumping as you zoom past the fit.
  function clampAxis(pos, lo, hi, screen, zoom, margin) {
    const span = (hi - lo) * zoom + margin * 2;
    if (span <= screen) return screen / 2 - ((lo + hi) / 2) * zoom;
    const panMargin = Math.max(margin, Math.min(screen * PAN_MARGIN_FRACTION, margin + (span - screen) / 2));
    const maxPos = panMargin - lo * zoom;
    const minPos = screen - panMargin - hi * zoom;
    return Math.max(minPos, Math.min(maxPos, pos));
  }

  /** Clamp a world offset (at the current zoom) into the pan limits. */
  function clampPosition(x, y) {
    if (!bounds) return { x, y };
    const w = app.screen.width;
    const h = app.screen.height;
    const m = screenMargin(w, h);
    const z = world.scale.x;
    return {
      x: clampAxis(x, bounds.minX, bounds.maxX, w, z, m),
      y: clampAxis(y, bounds.minY, bounds.maxY, h, z, m),
    };
  }

  /** Enforce the zoom and pan limits (call each frame: covers window resizes). */
  function clamp() {
    if (!bounds) return;
    const { min, max } = zoomLimits();
    const z = world.scale.x;
    if (z < min || z > max) {
      zoomTo(Math.max(min, Math.min(max, z)), app.screen.width / 2, app.screen.height / 2);
      return;
    }
    const p = clampPosition(world.x, world.y);
    world.x = p.x;
    world.y = p.y;
  }

  /** Zoom to `zoom`, keeping the world point under screen point (sx, sy) fixed. */
  function zoomTo(zoom, sx, sy) {
    const { min, max } = bounds ? zoomLimits() : { min: 0.01, max: MAX_ZOOM };
    const z = Math.max(min, Math.min(max, zoom));
    const wx = (sx - world.x) / world.scale.x;
    const wy = (sy - world.y) / world.scale.y;
    world.scale.set(z);
    const p = clampPosition(sx - wx * z, sy - wy * z);
    world.x = p.x;
    world.y = p.y;
  }

  function panBy(dx, dy) {
    const p = clampPosition(world.x + dx, world.y + dy);
    world.x = p.x;
    world.y = p.y;
  }

  /** Set the network extent (world units) and frame it on screen. */
  function fit(newBounds) {
    bounds = newBounds;
    const z = fitZoom();
    world.scale.set(z);
    world.x = app.screen.width / 2 - ((bounds.minX + bounds.maxX) / 2) * z;
    world.y = app.screen.height / 2 - ((bounds.minY + bounds.maxY) / 2) * z;
  }

  /** Mouse wheel zoom, drag pan and two-finger pinch on `canvas`. */
  function attachControls(canvas) {
    const local = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = local(e.clientX, e.clientY);
      zoomTo(world.scale.x * Math.exp(-e.deltaY * 0.001), p.x, p.y);
    }, { passive: false });

    // Pan: follow the primary pointer only, so a pinch's second finger
    // doesn't pan twice. A small threshold keeps a tap from jittering the view.
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      drag = { x: e.clientX, y: e.clientY, moved: false };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || !e.isPrimary || pinch) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      drag.moved = true;
      drag.x = e.clientX;
      drag.y = e.clientY;
      panBy(dx, dy);
    });
    const endDrag = () => { drag = null; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', endDrag);

    // Pinch: zoom about the fingers' midpoint, and pan with it.
    let pinch = null;
    const pinchState = (e) => {
      const [t0, t1] = e.touches;
      const mid = local((t0.clientX + t1.clientX) / 2, (t0.clientY + t1.clientY) / 2);
      return { dist: Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY), mid };
    };
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      pinch = pinchState(e);
      drag = null;
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 2 || !pinch) return;
      e.preventDefault();
      const now = pinchState(e);
      panBy(now.mid.x - pinch.mid.x, now.mid.y - pinch.mid.y);
      zoomTo(world.scale.x * (now.dist / (pinch.dist || 1)), now.mid.x, now.mid.y);
      pinch = now;
    }, { passive: false });
    canvas.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) pinch = null;
    });
  }

  return { fit, clamp, clampPosition, zoomTo, panBy, attachControls };
}
