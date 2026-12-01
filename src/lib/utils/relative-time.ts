/** Time left until `date`, as shown in "Expires in ...", or 'Expired' once it has passed. */
export const formatRelativeTime = (date: Date, now: Date): string => {
	const diffMs = date.getTime() - now.getTime();
	const diffMins = Math.floor(diffMs / 60000);
	const diffHours = Math.floor(diffMins / 60);
	const diffDays = Math.floor(diffHours / 24);

	if (diffMins < 0) return 'Expired';
	if (diffMins < 60) return `${diffMins} minute${diffMins !== 1 ? 's' : ''}`;
	if (diffHours < 24) return `${diffHours} hour${diffHours !== 1 ? 's' : ''}`;
	return `${diffDays} day${diffDays !== 1 ? 's' : ''}`;
};
