import { BrowserRouter, Route, Routes } from "react-router-dom";
import Header from "./components/Header.jsx";
import Footer from "./components/Footer.jsx";
import Landing from "./pages/Landing.jsx";
import Factory from "./pages/Factory.jsx";
import Supplier from "./pages/Supplier.jsx";
import Ops from "./pages/Ops.jsx";
import MapPage from "./pages/Map.jsx";
import FeaturesIndex from "./pages/features/FeaturesIndex.jsx";
import FeaturePage from "./pages/features/FeaturePage.jsx";

export default function App() {
  return (
    <BrowserRouter>
      <div className="app">
        <Header />
        <main className="app-main" id="view" tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/factory" element={<Factory />} />
            <Route path="/supplier" element={<Supplier />} />
            <Route path="/ops" element={<Ops />} />
            <Route path="/map" element={<MapPage />} />
            <Route path="/features" element={<FeaturesIndex />} />
            <Route path="/features/:name" element={<FeaturePage />} />
            <Route path="*" element={<Landing />} />
          </Routes>
        </main>
        <Footer />
      </div>
    </BrowserRouter>
  );
}
