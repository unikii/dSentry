import { Component, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tStatic } from "@/i18n";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-destructive/40 bg-destructive/5 px-6 py-16 text-center">
          <AlertTriangle className="text-destructive size-10" />
          <div>
            <p className="text-lg font-semibold">{tStatic("error.title")}</p>
            <p className="text-muted-foreground mt-1 max-w-md text-sm">
              {this.state.error.message || tStatic("error.fallback")}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => this.setState({ error: null })}
          >
            <RefreshCw className="size-4" />
            {tStatic("common.retry")}
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}
