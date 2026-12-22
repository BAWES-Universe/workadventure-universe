/**
 * A test run has no homeserver still taking a request, so a clearing of a chat does not wait a minute for one. The server never sets this;
 * the tests that check the wait set their own length on the bridge.
 */
import { pictureSettlePolicy } from '../../services/pictureSettlePolicy';

pictureSettlePolicy.settleMs = 0;
