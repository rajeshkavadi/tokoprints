import { useEffect, useRef, useState } from "react";
import { meshBounds } from "@/lib/mesh";

/** Rotatable preview of a triangle mesh. three.js is loaded only when a model is shown. */
export function ModelViewer({ mesh, label }: { mesh: Float32Array; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let stopped = false, cleanup = () => {};
    setFailed(false);
    void (async () => {
      const [THREE, { OrbitControls }] = await Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js")]);
      if (stopped) return;
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(mesh, 3));
      geometry.computeVertexNormals();
      const { min, max, size } = meshBounds(mesh), radius = Math.hypot(...size) / 2 || 1;
      const material = new THREE.MeshStandardMaterial({ color: 0xd9cfc0, roughness: 0.75, side: THREE.DoubleSide });
      const model = new THREE.Mesh(geometry, material);
      model.position.set(-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -(min[2] + max[2]) / 2);
      const scene = new THREE.Scene(), key = new THREE.DirectionalLight(0xffffff, 2.2);
      const camera = new THREE.PerspectiveCamera(35, 1, radius / 50, radius * 30);
      camera.up.set(0, 0, 1);
      camera.position.set(radius * 1.3, -radius * 3.1, radius * 1.1);
      key.position.set(-1, -1.5, 2);
      camera.add(key);
      scene.add(model, camera, new THREE.HemisphereLight(0xffffff, 0x8a7f70, 1.4));
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enablePan = false;
      controls.minDistance = radius * 1.3;
      controls.maxDistance = radius * 8;
      const draw = () => renderer.render(scene, camera);
      controls.addEventListener("change", draw);
      const resize = new ResizeObserver(() => {
        const { clientWidth: width, clientHeight: height } = element;
        if (!width || !height) return;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(width, height);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        draw();
      });
      controls.update();
      element.appendChild(renderer.domElement);
      resize.observe(element);
      cleanup = () => { resize.disconnect(); controls.dispose(); geometry.dispose(); material.dispose(); renderer.dispose(); renderer.domElement.remove(); };
    })().catch(() => { if (!stopped) setFailed(true); });
    return () => { stopped = true; cleanup(); };
  }, [mesh]);
  return <div className="space-y-2">
    <div ref={host} role="img" aria-label={label} className="h-72 w-full overflow-hidden rounded-lg bg-muted sm:h-96 [&>canvas]:touch-none">
      {failed && <p className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">The preview is not available on this device. You can still continue.</p>}
    </div>
    {!failed && <p className="text-xs text-muted-foreground">Drag to turn · Scroll or pinch to zoom</p>}
  </div>;
}
