import { LocationProvider, Router, Route, ErrorBoundary } from "preact-iso";
import { Shell } from "@/components/Shell";
import { Home } from "@/routes/Home";
import { TitleDetail } from "@/routes/TitleDetail";
import { Search } from "@/routes/Search";
import { Discover } from "@/routes/Discover";
import { Library } from "@/routes/Library";
import { MyCinema } from "@/routes/MyCinema";
import { Downloads } from "@/routes/Downloads";
import { Settings } from "@/routes/Settings";
import { Auth } from "@/routes/Auth";
import { Player } from "@/routes/Player";

export function App() {
  return (
    <LocationProvider>
      <Shell>
        <ErrorBoundary>
          <Router>
            <Route path="/" component={Home} />
            <Route path="/home" component={Home} />
            <Route path="/auth" component={Auth} />
            <Route path="/title/:id" component={TitleDetail} />
            <Route path="/search" component={Search} />
            <Route path="/discover" component={Discover} />
            <Route path="/library" component={Library} />
            <Route path="/mycinema" component={MyCinema} />
            <Route path="/downloads" component={Downloads} />
            <Route path="/settings" component={Settings} />
            <Route path="/play/:id" component={Player} />
          </Router>
        </ErrorBoundary>
      </Shell>
    </LocationProvider>
  );
}