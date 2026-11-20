// Kept in its own module so unit tests never have to resolve the `?worker&url` query.
import workletUrl from './pcm-worklet.ts?worker&url';

export { workletUrl };
