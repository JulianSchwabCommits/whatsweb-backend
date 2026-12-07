import { handleApi, type Env } from './api';

export { ChatHub } from './hub';

export default { fetch: handleApi } satisfies ExportedHandler<Env>;
