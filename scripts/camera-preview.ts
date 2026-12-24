import {
  BufferGeometry, CameraHelper, Line, LineBasicMaterial, PerspectiveCamera, Points,
  PointsMaterial, Scene, Vector2, Vector3, Vector4, type WebGLRenderer,
} from 'three';

export function createCameraPreview(path: readonly Vector3[] = []) {
  const overlay = new Scene();
  const lens = new PerspectiveCamera();
  const cone = new CameraHelper(lens);
  cone.frustumCulled = false;
  const point = new Points(new BufferGeometry().setFromPoints([new Vector3()]),
    new PointsMaterial({color: 0xff4969, size: 9, sizeAttenuation: false, depthTest: false}));
  point.renderOrder = 2;
  overlay.add(cone, point);
  const trail = path.length < 2 ? null : new Line(new BufferGeometry().setFromPoints([...path]),
    new LineBasicMaterial({color: 0x3de6c3, depthTest: false}));
  if (trail) overlay.add(trail);
  for (const obj of overlay.children) obj.layers.enableAll();
  let disposed = false;

  function draw(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera,
                observer: PerspectiveCamera, target: Vector3) {
    if (disposed) throw new Error('机位预览已释放');
    if (renderer.getRenderTarget()) throw new Error('请用独立预览画布，先结束离屏渲染');
    const {x: w, y: h} = renderer.getSize(new Vector2());
    if (w < 1 || h < 1) throw new Error('预览画布太小');
    camera.updateWorldMatrix(true, false);
    observer.updateWorldMatrix(true, false);
    const depth = -target.clone().applyMatrix4(camera.matrixWorldInverse).z;
    if (!(depth > camera.near && depth < camera.far)) throw new Error('目标深度超出相机裁剪范围');
    point.position.copy(target);

    const min = new Vector2(), max = new Vector2();
    camera.getViewBounds(camera.near, min, max);
    lens.near = camera.near;
    lens.far = depth;
    lens.matrixWorld.copy(camera.matrixWorldInverse).invert();
    lens.projectionMatrix.makePerspective(min.x, max.x, max.y, min.y, lens.near, depth);
    lens.projectionMatrixInverse.copy(lens.projectionMatrix).invert();
    cone.update();

    const viewport = renderer.getViewport(new Vector4());
    const scissor = renderer.getScissor(new Vector4());
    const clipped = renderer.getScissorTest(), autoClear = renderer.autoClear;
    observer.getViewBounds(observer.near, min, max);
    const aspect = (max.x - min.x) / (max.y - min.y);
    const width = Math.round(Math.min(w, h * aspect));
    const height = Math.round(Math.min(h, w / aspect));
    if (!(width > 0 && height > 0)) throw new Error('请检查观察镜头宽高比和画布尺寸');
    const x = Math.floor((w - width) / 2), y = Math.floor((h - height) / 2);
    try {
      renderer.setScissorTest(false);
      renderer.clear();
      renderer.setScissorTest(true);
      renderer.setViewport(x, y, width, height);
      renderer.setScissor(x, y, width, height);
      renderer.autoClear = true;
      renderer.render(scene, observer);
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(overlay, observer);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setViewport(viewport.x, viewport.y, viewport.z, viewport.w);
      renderer.setScissor(scissor.x, scissor.y, scissor.z, scissor.w);
      renderer.setScissorTest(clipped);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cone.dispose();
    point.geometry.dispose();
    point.material.dispose();
    trail?.geometry.dispose();
    trail?.material.dispose();
  }
  return {draw, dispose};
}
