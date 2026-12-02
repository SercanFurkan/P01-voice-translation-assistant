import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../src/components/Button';
import { Dialog } from '../src/components/Dialog';
import { GlassPanel } from '../src/components/GlassPanel';
import { Icon } from '../src/components/Icon';
import { Logo } from '../src/components/Logo';
import { StatusChip } from '../src/components/StatusChip';
import { TextField } from '../src/components/TextField';
import { Toast } from '../src/components/Toast';

describe('TextField', () => {
  it('wires the label to the input', () => {
    render(<TextField label="Email" type="email" autoComplete="email" />);
    const input = screen.getByLabelText('Email') as HTMLInputElement;
    expect(input.type).toBe('email');
    expect(input.autocomplete).toBe('email');
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('announces the error through aria-describedby', () => {
    render(<TextField label="Password" type="password" autoComplete="new-password" error="Use at least 8 characters" />);
    const input = screen.getByLabelText('Password');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const error = screen.getByText('Use at least 8 characters');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
    expect(error.getAttribute('role')).toBe('alert');
  });

  it('keeps a hint and an error both described', () => {
    render(<TextField label="Name" type="text" autoComplete="name" hint="As on your invites" error="Enter your name" />);
    const ids = screen.getByLabelText('Name').getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids).toContain(screen.getByText('As on your invites').id);
    expect(ids).toContain(screen.getByText('Enter your name').id);
  });

  it('forwards the ref so forms can focus the first invalid field', () => {
    const ref = createRef<HTMLInputElement>();
    render(<TextField label="Email" type="email" autoComplete="email" ref={ref} />);
    expect(ref.current).toBe(screen.getByLabelText('Email'));
  });
});

describe('Button', () => {
  it('loading sets aria-busy, keeps the label and blocks clicks', () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" loading onClick={onClick}>
        Create account
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Create account' });
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('is not busy by default and defaults to type button', () => {
    const onClick = vi.fn();
    render(
      <Button variant="secondary" onClick={onClick}>
        Cancel
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Cancel' });
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.getAttribute('type')).toBe('button');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('exposes variant and size as data attributes for styling', () => {
    render(
      <Button variant="ghost" size="lg">
        More
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'More' });
    expect(button.dataset.variant).toBe('ghost');
    expect(button.dataset.size).toBe('lg');
  });
});

describe('Dialog', () => {
  function Example({ onCancel = () => {} }: { onCancel?: () => void }) {
    return (
      <>
        <button type="button">Outside</button>
        <Dialog open title="End the meeting?" onCancel={onCancel}>
          <button type="button">First</button>
          <button type="button">Last</button>
        </Dialog>
      </>
    );
  }

  it('is labelled by its title and moves focus inside', () => {
    render(<Example />);
    const dialog = screen.getByRole('dialog', { name: 'End the meeting?' });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('cancels on Escape', () => {
    const onCancel = vi.fn();
    render(<Example onCancel={onCancel} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('traps focus: Tab from the last control wraps to the first, Shift+Tab the other way', () => {
    render(<Example />);
    const dialog = screen.getByRole('dialog');
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('keeps focus inside when Tab starts from outside the dialog', () => {
    render(<Example />);
    const dialog = screen.getByRole('dialog');
    screen.getByRole('button', { name: 'Outside', hidden: true }).focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('renders nothing when closed and restores focus on close', () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const { rerender } = render(
      <Dialog open title="Hi" onCancel={() => {}}>
        <button type="button">Ok</button>
      </Dialog>,
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    rerender(
      <Dialog open={false} title="Hi" onCancel={() => {}}>
        <button type="button">Ok</button>
      </Dialog>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('supports the alertdialog role for confirmations', () => {
    render(
      <Dialog open role="alertdialog" title="Sure?" onCancel={() => {}}>
        <button type="button">Yes</button>
      </Dialog>,
    );
    expect(screen.getByRole('alertdialog', { name: 'Sure?' })).toBeTruthy();
  });
});

describe('GlassPanel', () => {
  it('marks the strength and honours the as prop', () => {
    render(
      <GlassPanel strength="readable" as="section" aria-label="Transcript">
        Hello
      </GlassPanel>,
    );
    const panel = screen.getByRole('region', { name: 'Transcript' });
    expect(panel.tagName).toBe('SECTION');
    expect(panel.dataset.strength).toBe('readable');
  });

  it('defaults to a div', () => {
    const { container } = render(<GlassPanel strength="strong">x</GlassPanel>);
    expect(container.firstElementChild?.tagName).toBe('DIV');
  });
});

describe('Logo, Icon, StatusChip, Toast', () => {
  it('Logo has an accessible name and two rings', () => {
    const { container } = render(<Logo />);
    expect(screen.getByText('Minuvo')).toBeTruthy();
    expect(container.querySelectorAll('circle')).toHaveLength(2);
  });

  it('Icon is decorative unless labelled', () => {
    const { container, rerender } = render(<Icon name="mic" />);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    rerender(<Icon name="mic" label="Microphone" />);
    expect(screen.getByRole('img', { name: 'Microphone' })).toBeTruthy();
  });

  it('StatusChip shows its text and tone', () => {
    render(<StatusChip tone="live">Connected</StatusChip>);
    expect(screen.getByText('Connected').closest('[data-tone]')?.getAttribute('data-tone')).toBe('live');
  });

  it('Toast announces politely, errors assertively, and can be dismissed', () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<Toast onDismiss={onDismiss}>Saved</Toast>);
    expect(screen.getByRole('status')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
    rerender(<Toast tone="error">Could not save</Toast>);
    expect(screen.getByRole('alert').textContent).toContain('Could not save');
  });
});
