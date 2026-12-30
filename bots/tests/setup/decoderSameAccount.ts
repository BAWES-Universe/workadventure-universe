/**
 * A test run is not root, so the decoder child could not be run as another account: tests that decode a real picture let it run as the
 * test's own. The server never sets this; the test that checks the refusal turns it off again.
 */
import { decoderPolicy } from '../../services/decoderPolicy';

decoderPolicy.sameAccountAllowed = true;
