// A screen that throws while drawing must not take the whole CRM with it.
// Without this React unmounts everything, menu included, and leaves a blank page.

import { Component, type ReactNode } from 'react';
import { useLanguage } from '../lib/i18n';
import { useRouter } from '../lib/router';

const COPY = {
  en: {
    title: 'This screen could not be shown.',
    hint: 'Nothing you saved is lost. Reload, or open another screen from the menu. If you were recording money or a booking, check it was saved before entering it again.',
    reload: 'Reload',
  },
  ru: {
    title: 'Этот экран не удалось показать.',
    hint: 'Сохранённое не пропало. Обновите страницу или откройте другой экран из меню. Если вы записывали деньги или бронь, проверьте, что запись сохранилась, прежде чем вводить снова.',
    reload: 'Обновить',
  },
} as const;

type Props = { resetKey: string; copy: (typeof COPY)[keyof typeof COPY]; children: ReactNode };

class Boundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // Opening another screen tries again; the screen is not remounted otherwise.
  componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { copy } = this.props;
    return (
      <div className="notice warn" role="alert">
        <p>{copy.title}</p>
        <p>{copy.hint}</p>
        <button type="button" onClick={() => window.location.reload()}>{copy.reload}</button>
      </div>
    );
  }
}

export function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { path } = useRouter();
  const { language } = useLanguage();
  return <Boundary resetKey={path} copy={COPY[language]}>{children}</Boundary>;
}
