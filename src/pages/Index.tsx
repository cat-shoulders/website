import { lazy, Suspense, useCallback, useState } from "react";
import LinkButtons from "../components/LinkButtons";
import AsciiIntro from "../components/AsciiIntro";
const AsciiCat = lazy(() => import("../components/AsciiCat"));

// Users who ask for reduced motion skip the intro.
const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const Index = () => {
  const [introDone, setIntroDone] = useState(prefersReducedMotion);
  const finishIntro = useCallback(() => setIntroDone(true), []);
  const [sceneReady, setSceneReady] = useState(false);
  const markSceneReady = useCallback(() => setSceneReady(true), []);

  return (
    <main className="fixed inset-0 overflow-hidden bg-gradient-to-b from-gray-900 to-gray-800">
      <h1 className="sr-only">CatShoulder.dev</h1>
      {/* the scene loads under the intro, so it is ready when the intro fades out */}
      <Suspense fallback={null}>
        <AsciiCat onReady={markSceneReady} />
      </Suspense>
      {!introDone && <AsciiIntro ready={sceneReady} onDone={finishIntro} />}
      {introDone && <LinkButtons />}
    </main>
  );
};

export default Index;
