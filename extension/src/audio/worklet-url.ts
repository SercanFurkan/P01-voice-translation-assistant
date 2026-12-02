// Own module so unit tests never resolve the `?worker&url` query.
import workletUrl from './pcm-worklet.ts?worker&url';

export { workletUrl };
