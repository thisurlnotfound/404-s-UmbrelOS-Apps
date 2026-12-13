async function bindSettings(section, fieldId, property) {
  const form = document.getElementById(section + '-form');
  const field = document.getElementById(fieldId);
  const button = form.querySelector('button');
  const status = form.querySelector('[role="status"]');
  const route = '/api/' + section;

  async function request(options) {
    const response = await fetch(route, { ...options, signal: AbortSignal.timeout(8000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'Request failed.');
    return data;
  }

  status.textContent = 'Loading settings…';
  try {
    field.value = (await request())[property];
    field.disabled = false;
    button.disabled = false;
    status.textContent = '';
  } catch {
    status.classList.add('error');
    status.textContent = 'Could not load settings. Reload the page to try again.';
    return;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    field.readOnly = true;
    status.classList.remove('error');
    status.textContent = 'Saving…';
    try {
      const data = await request({
        method: 'POST',
        headers: { 'X-Mining-Monitor': section, 'Content-Type': 'text/plain; charset=utf-8' },
        body: field.value,
      });
      field.value = data[property];
      status.textContent = 'Saved.';
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
    } finally {
      field.readOnly = false;
      button.disabled = false;
    }
  });
}

void bindSettings('wallet', 'wallet-address', 'address');
void bindSettings('neb-wallet', 'neb-wallet-address', 'address');
void bindSettings('kryptex', 'kryptex-accounts', 'configuration');
