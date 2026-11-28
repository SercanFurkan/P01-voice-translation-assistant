import { useRef } from 'react';
import '../landing/landing.css';
import Close from '../landing/sections/Close';
import Footer from '../landing/sections/Footer';
import Hero from '../landing/sections/Hero';
import HowItWorks from '../landing/sections/HowItWorks';
import NotesBeat from '../landing/sections/NotesBeat';
import Problem from '../landing/sections/Problem';
import Solution from '../landing/sections/Solution';
import { useScrollStory } from '../landing/use-scroll-story';

export default function LandingPage() {
  const rootRef = useRef<HTMLElement>(null);
  useScrollStory(rootRef);
  return (
    <main className="lp" ref={rootRef} data-story-root>
      <Hero />
      <Problem />
      <Solution />
      <HowItWorks />
      <NotesBeat />
      <Close />
      <Footer />
    </main>
  );
}
