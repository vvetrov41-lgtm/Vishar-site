// Node compatibility entrypoint. Never load this module in the Worker.
import {createPublisherCore} from './publish-core.mjs';
import {createCliStore} from './r2-cli-store.mjs';
export {admit} from './publish-core.mjs';
const core=createPublisherCore(createCliStore);
export const {publish,r2Store,r2BindingStore}=core;
