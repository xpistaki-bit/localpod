#!/usr/bin/env node
// Local Pod command line – run inside the container:
//   docker compose exec localpod node src/cli.js <command> ...
import {
  findUserByEmail, createUser, setPassword, setAdmin, deleteUser, listUsers, generatePassword,
} from './users.js';

const [cmd, ...args] = process.argv.slice(2);

const help = `Local Pod CLI

Usage: node src/cli.js <command> [arguments]

  list-users                         Show all accounts
  reset-password <email> [password]  Set a new password (random one if omitted)
  create-user <email> [password] [--admin]
                                     Create an account (random password if omitted)
  set-admin <email> on|off           Grant or revoke administrator rights
  delete-user <email>                Delete an account

Example (Docker):
  docker compose exec localpod node src/cli.js reset-password me@example.com
`;

function need(email) {
  const u = findUserByEmail(String(email || '').toLowerCase());
  if (!u) { console.error(`No account with e-mail "${email}"`); process.exit(1); }
  return u;
}

try {
  switch (cmd) {
    case 'list-users': {
      const users = listUsers();
      if (!users.length) console.log('No accounts yet – the first person to register in the web UI becomes admin.');
      for (const u of users) {
        const last = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'never';
        console.log(`${u.isAdmin ? '[admin] ' : '        '}${u.email}   (last login: ${last})`);
      }
      break;
    }
    case 'reset-password': {
      const u = need(args[0]);
      const pw = args[1] || generatePassword();
      await setPassword(u.id, pw);
      console.log(`New password for ${u.email}: ${pw}\nAll existing sessions of this account were signed out.`);
      break;
    }
    case 'create-user': {
      const admin = args.includes('--admin');
      const [email, pwArg] = args.filter((a) => a !== '--admin');
      const pw = pwArg || generatePassword();
      const u = await createUser(email, pw, { isAdmin: admin });
      console.log(`Created ${u.isAdmin ? 'admin ' : ''}account ${u.email} with password: ${pw}`);
      break;
    }
    case 'set-admin': {
      const u = need(args[0]);
      if (!['on', 'off'].includes(args[1])) throw new Error('Use "on" or "off"');
      setAdmin(u.id, args[1] === 'on');
      console.log(`${u.email} is ${args[1] === 'on' ? 'now' : 'no longer'} an administrator.`);
      break;
    }
    case 'delete-user': {
      const u = need(args[0]);
      deleteUser(u.id);
      console.log(`Deleted ${u.email}.`);
      break;
    }
    default:
      console.log(help);
      process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
