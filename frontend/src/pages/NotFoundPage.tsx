import { Link } from 'react-router';
import { AuthLayout } from './auth-layout';

export default function NotFoundPage() {
  return (
    <AuthLayout title="Page not found" intro="That page does not exist or has moved.">
      <Link to="/" className="mn-button" data-variant="primary" data-size="md">
        Back to home
      </Link>
    </AuthLayout>
  );
}
