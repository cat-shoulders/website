import { lazy, Suspense } from "react";
import LinkButtons from "../components/LinkButtons";
const AsciiCat = lazy(() => import("../components/AsciiCat"));

const Index = () => (
  <main className="fixed inset-0 overflow-hidden bg-gradient-to-b from-gray-900 to-gray-800">
    <h1 className="sr-only">CatShoulder.dev</h1>
    <Suspense fallback={null}>
      <AsciiCat />
    </Suspense>
    <LinkButtons />
  </main>
);

export default Index;
