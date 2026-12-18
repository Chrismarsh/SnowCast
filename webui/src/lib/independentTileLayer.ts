import WebGLTile from 'ol/layer/WebGLTile';
import TileQueue, { getTilePriority } from 'ol/TileQueue';
import { DROP } from 'ol/structs/PriorityQueue';
import type { FrameState } from 'ol/Map';

/** Basemap image requests must not occupy every slot needed by scientific
 * tiles. Canvas RasterSource already has its own queue; give WebGL the same
 * independence while retaining OL's viewport priorities and tile cache.
 * RasterRequests still bounds HTTP concurrency across all model layers.
 */
export class IndependentTileLayer extends WebGLTile {
  private scientificFrame?: FrameState;
  private scientificQueue = new TileQueue((...args) => this.scientificFrame
    ? getTilePriority(this.scientificFrame, ...args) : DROP, () => this.changed());

  override render(frameState: FrameState | null, target: HTMLElement): HTMLElement {
    if (!frameState) return super.render(frameState, target);
    const frame = { ...frameState, tileQueue: this.scientificQueue };
    this.scientificFrame = frame;
    const element = super.render(frame, target);
    // Keep animation requests on the map's frame without replacing its queue.
    frameState.animate ||= frame.animate;
    this.scientificQueue.reprioritize();
    this.scientificQueue.loadMoreTiles(6, 6);
    return element;
  }

  override unrender() {
    this.scientificFrame = undefined;
    this.scientificQueue.clear();
    super.unrender();
  }

  protected override disposeInternal() {
    this.scientificFrame = undefined;
    this.scientificQueue.clear();
    super.disposeInternal();
  }
}
