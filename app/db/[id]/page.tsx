import DbDetailsClient from "./db-details-client";

interface DetailsPageProps {
  params: Promise<{ id: string }>;
}

export default async function DatabaseDetailsPage({ params }: DetailsPageProps) {
  const { id } = await params;
  return <DbDetailsClient id={id} />;
}
