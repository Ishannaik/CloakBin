/**
 * Time left until `date`, as shown in "Expires in ...", or 'Expired' once it has passed.
 * Rounds up: a paste viewed just after it was created still shows its full lifetime, and
 * "0 minutes" never appears. 59m30s left reads "1 hour", not "60 minutes".
 */
export const formatRelativeTime = (date: Date, now: Date): string => {
	const diffMs = date.getTime() - now.getTime();
	// Matches the stores, which serve a paste only while expires_at > now.
	if (diffMs <= 0) return 'Expired';

	const diffMins = Math.ceil(diffMs / 60000);
	const diffHours = Math.ceil(diffMs / 3600000);
	const diffDays = Math.ceil(diffMs / 86400000);

	if (diffMins < 60) return `${diffMins} minute${diffMins !== 1 ? 's' : ''}`;
	if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? 's' : ''}`;
	return `${diffDays} day${diffDays !== 1 ? 's' : ''}`;
};
