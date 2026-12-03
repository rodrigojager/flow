import { useEffect, useState } from 'react';
import { INBOX_REFRESH_MS, inboxApi } from './inbox-api';

/**
 * The number of items waiting for a person, polled from the inbox route while the caller is mounted; `undefined`
 * until the first answer (and while the server cannot be reached).
 */
export function useInboxCount(): number | undefined {
    const [count, setCount] = useState<number>();
    useEffect(() => {
        let alive = true;
        const load = () => {
            inboxApi.list()
                .then(page => { if (alive) setCount(page.total); })
                .catch(() => { if (alive) setCount(undefined); });
        };
        load();
        const timer = window.setInterval(load, INBOX_REFRESH_MS);
        return () => {
            alive = false;
            window.clearInterval(timer);
        };
    }, []);
    return count;
}
