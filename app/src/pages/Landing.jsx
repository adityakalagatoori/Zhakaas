import V1Hero from "../components/landing/V1Hero.jsx";
import V2Story from "../components/landing/V2Story.jsx";
import V3Flow from "../components/landing/V3Flow.jsx";
import V4Stats from "../components/landing/V4Stats.jsx";
import V5Process from "../components/landing/V5Process.jsx";
import V6Gallery from "../components/landing/V6Gallery.jsx";
import V7Compare from "../components/landing/V7Compare.jsx";
import V8Factory3D from "../components/landing/V8Factory3D.jsx";
import V9Parts3D from "../components/landing/V9Parts3D.jsx";
import V10Footer from "../components/landing/V10Footer.jsx";

// Home page: the ten sections of the landing story, in order.
export default function Landing() {
  return (
    <main className="landing" id="main">
      <V1Hero />
      <V2Story />
      <V3Flow />
      <V4Stats />
      <V5Process />
      <V6Gallery />
      <V7Compare />
      <V8Factory3D />
      <V9Parts3D />
      <V10Footer />
    </main>
  );
}
