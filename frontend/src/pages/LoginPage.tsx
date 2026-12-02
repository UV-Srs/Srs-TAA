import React, { useState } from 'react';
import { loginUser } from '../api';
import { User } from '../types';
import { LogIn, Eye, EyeOff, UserCheck, AlertCircle } from 'lucide-react';

interface LoginPageProps {
  onLoginSuccess: (user: User) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setErrorMsg('Please enter both your username and password.');
      return;
    }

    try {
      setIsLoading(true);
      setErrorMsg(null);
      const res = await loginUser(username.trim().toLowerCase(), password);
      onLoginSuccess(res.user);
    } catch (err: any) {
      setErrorMsg(err.message || 'Login failed. Please check your username and password.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] flex flex-col justify-center items-center p-4 select-none">
      <div className="w-full max-w-sm sv-card p-8 space-y-6">
        {/* Brand */}
        <div className="text-center space-y-2">
          <img src="/srs-logo.png" alt="SRS Consulting" className="w-14 h-14 object-contain mx-auto" />
          <div>
            <h1 className="text-xl font-semibold text-[var(--ink)] tracking-tight">
              AI-Smart Scan
            </h1>
            <p className="sub text-xs mt-0.5">
              Lot inspection made simple
            </p>
          </div>
        </div>

        {/* Login Form */}
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-700">Username or Employee ID</label>
            <div className="relative">
              <input
                type="text"
                required
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full border border-slate-300 rounded-xl px-3.5 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent transition-all placeholder-slate-400 font-medium"
                placeholder="Enter your username or employee ID"
              />
              <UserCheck className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block font-semibold text-slate-700">Password</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-slate-300 rounded-xl px-3.5 py-2 pr-9 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-black focus:border-transparent transition-all placeholder-slate-400"
                placeholder="Enter your password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="border border-red-200 bg-red-50 text-red-700 p-3 rounded-xl flex items-center gap-2 text-xs leading-snug">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading || !username || !password}
            className="btn primary w-full mt-2 disabled:opacity-40"
          >
            <LogIn className="w-4 h-4" />
            <span>{isLoading ? 'Signing In...' : 'Sign In'}</span>
          </button>
        </form>

        <div className="pt-1 text-center text-[11px] text-slate-400 border-t border-slate-100">
          Industrial Quality & Batch Inspection Management
        </div>

        {/* Powered by */}
        <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-400">
          <span>Powered by</span>
          <img src="/srs-logo.png" alt="SRS" className="h-4 w-4 object-contain" />
          <span className="font-semibold text-slate-500">SRS Consulting Inc.</span>
        </div>
      </div>
    </div>
  );
};
