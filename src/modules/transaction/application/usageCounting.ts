import { SubscriptionModule } from '../../subscription/subscriptionModule';
import { UserModule } from '../../user/userModule';

/** The free-tier usage counters a record change moves; given at creation (#867), left out where nothing is counted. */
export interface UsageCounting {
  subscriptionModule: SubscriptionModule;
  userModule: UserModule;
}
