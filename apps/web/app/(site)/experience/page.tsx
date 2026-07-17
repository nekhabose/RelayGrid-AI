import { Experience } from '@/components/experience/Experience';

/**
 * `/experience` — the public cinematic landing experience. A thin server
 * component: it streams instantly, and the interactive client root
 * (`<Experience/>`) lazily pulls in the WebGL bundle on the client only.
 */
export default function ExperiencePage(): React.JSX.Element {
  return <Experience />;
}
