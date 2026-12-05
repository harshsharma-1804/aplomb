import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

export function DetailBackLink({ to, label }: { to: string; label: string }) {
  return <Link to={to} className="ui-iconbtn ui-iconbtn--bordered" aria-label={label} title={label}>
    <ArrowLeft aria-hidden="true" />
  </Link>;
}
