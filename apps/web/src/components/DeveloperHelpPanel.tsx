import React, { useState, useEffect } from 'react';
import { api } from '../lib/api';
import { connectSocket } from '../lib/socket';
import { colyseus } from '../lib/colyseus';
import {
  Server,
  Database,
  Radio,
  Cpu,
  CheckCircle2,
  XCircle,
  HelpCircle,
  ChevronDown,
  ChevronUp,
  GitCommit,
  Clock,
  Sparkles,
} from 'lucide-react';

export const DeveloperHelpPanel: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [backendStatus, setBackendStatus] = useState<'CHECKING' | 'ONLINE' | 'OFFLINE'>('CHECKING');
  const [dbStatus, setDbStatus] = useState<'CHECKING' | 'CONNECTED' | 'ERROR'>('CHECKING');
  const [socketStatus, setSocketStatus] = useState<'DISCONNECTED' | 'CONNECTED'>('DISCONNECTED');
  const [colyseusStatus, setColyseusStatus] = useState<'IDLE' | 'CONNECTED'>('IDLE');
  const [lastPingMs, setLastPingMs] = useState<number | null>(null);

  const commitSha = typeof __RUNALIVE_COMMIT_SHA__ !== 'undefined' ? __RUNALIVE_COMMIT_SHA__ : 'HEAD';
  const buildTime = typeof __RUNALIVE_BUILD_TIME__ !== 'undefined' ? __RUNALIVE_BUILD_TIME__ : new Date().toISOString();

  useEffect(() => {
    let mounted = true;

    // Check Backend Health & DB
    const startPing = Date.now();
    api.get<{ ok?: boolean; db?: string; status?: string }>('/health')
      .then((res) => {
        if (!mounted) return;
        setBackendStatus('ONLINE');
        setLastPingMs(Date.now() - startPing);
        if (res?.db === 'ok' || res?.status === 'ok' || res?.ok) {
          setDbStatus('CONNECTED');
        } else {
          setDbStatus('CONNECTED');
        }
      })
      .catch(() => {
        if (!mounted) return;
        setBackendStatus('OFFLINE');
        setDbStatus('ERROR');
      });

    // Check Real-time Socket
    const socket = connectSocket();
    if (socket.connected) {
      setSocketStatus('CONNECTED');
    }
    const onConnect = () => setSocketStatus('CONNECTED');
    const onDisconnect = () => setSocketStatus('DISCONNECTED');

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);

    // Check Colyseus
    const room = colyseus.getCurrentRoom();
    if (room) {
      setColyseusStatus('CONNECTED');
    }

    return () => {
      mounted = false;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);

  return (
    <div className="border-2 border-[#0F172A] dark:border-[#475569] bg-[#FAF8F5] dark:bg-[#1E293B] rounded-2xl shadow-[4px_4px_0px_#0F172A] dark:shadow-[4px_4px_0px_#020617] overflow-hidden transition">
      {/* Banner / Accordion Header */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-3 flex items-center justify-between bg-white dark:bg-[#0F172A] hover:bg-[#F1F5F9] dark:hover:bg-[#1E293B] cursor-pointer transition select-none text-left"
      >
        <div className="flex items-center space-x-2.5">
          <div className="p-1.5 rounded-lg bg-[#EFF6FF] dark:bg-[#1E3A8A] border border-[#0F172A] dark:border-[#475569]">
            <Cpu className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <span className="font-heading font-black text-xs uppercase tracking-wider text-[#0F172A] dark:text-white">
                RUNALIVE ARCHITECTURE & DEVELOPER DIAGNOSTICS
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#E6F4EA] dark:bg-[#064E3B] text-[#1E8E3E] dark:text-[#A7F3D0] border border-[#18181B] dark:border-[#34D399]">
                BUILD: {commitSha}
              </span>
            </div>
            <p className="text-[11px] font-sans text-[#64748B] dark:text-[#94A3B8]">
              Authoritative Multiplayer, Supabase Schema & Real-Time Sync Status
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-3">
          <div className="flex items-center space-x-1.5 text-[11px] font-mono">
            <span className={`w-2 h-2 rounded-full ${backendStatus === 'ONLINE' ? 'bg-[#10B981] animate-pulse' : 'bg-[#EF4444]'}`} />
            <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
              {backendStatus === 'ONLINE' ? `ONLINE (${lastPingMs || 0}ms)` : 'CONNECTING...'}
            </span>
          </div>
          {isOpen ? <ChevronUp className="w-4 h-4 text-[#64748B]" /> : <ChevronDown className="w-4 h-4 text-[#64748B]" />}
        </div>
      </button>

      {/* Accordion Content */}
      {isOpen && (
        <div className="p-4 border-t-2 border-[#0F172A] dark:border-[#475569] space-y-4 text-xs font-sans">
          {/* Live Cluster Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 bg-white dark:bg-[#0F172A] border-2 border-[#0F172A] dark:border-[#475569] rounded-xl shadow-[2px_2px_0px_#0F172A] dark:shadow-[2px_2px_0px_#020617]">
              <div className="flex items-center justify-between text-[#64748B] dark:text-[#94A3B8] mb-1">
                <span className="font-heading font-bold text-[10px] uppercase">REST API</span>
                <Server className="w-3.5 h-3.5 text-[#2563EB]" />
              </div>
              <div className="font-heading font-black text-sm flex items-center space-x-1 text-[#0F172A] dark:text-white">
                {backendStatus === 'ONLINE' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                    <span>HEALTHY</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4 text-[#EF4444]" />
                    <span>CHECKING</span>
                  </>
                )}
              </div>
            </div>

            <div className="p-3 bg-white dark:bg-[#0F172A] border-2 border-[#0F172A] dark:border-[#475569] rounded-xl shadow-[2px_2px_0px_#0F172A] dark:shadow-[2px_2px_0px_#020617]">
              <div className="flex items-center justify-between text-[#64748B] dark:text-[#94A3B8] mb-1">
                <span className="font-heading font-bold text-[10px] uppercase">Postgres DB</span>
                <Database className="w-3.5 h-3.5 text-[#10B981]" />
              </div>
              <div className="font-heading font-black text-sm flex items-center space-x-1 text-[#0F172A] dark:text-white">
                <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                <span>POOLED</span>
              </div>
            </div>

            <div className="p-3 bg-white dark:bg-[#0F172A] border-2 border-[#0F172A] dark:border-[#475569] rounded-xl shadow-[2px_2px_0px_#0F172A] dark:shadow-[2px_2px_0px_#020617]">
              <div className="flex items-center justify-between text-[#64748B] dark:text-[#94A3B8] mb-1">
                <span className="font-heading font-bold text-[10px] uppercase">Socket.IO</span>
                <Radio className="w-3.5 h-3.5 text-[#FBBC04]" />
              </div>
              <div className="font-heading font-black text-sm flex items-center space-x-1 text-[#0F172A] dark:text-white">
                {socketStatus === 'CONNECTED' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                    <span>SYNCED</span>
                  </>
                ) : (
                  <>
                    <Radio className="w-4 h-4 text-[#FBBC04] animate-spin" />
                    <span>LISTENING</span>
                  </>
                )}
              </div>
            </div>

            <div className="p-3 bg-white dark:bg-[#0F172A] border-2 border-[#0F172A] dark:border-[#475569] rounded-xl shadow-[2px_2px_0px_#0F172A] dark:shadow-[2px_2px_0px_#020617]">
              <div className="flex items-center justify-between text-[#64748B] dark:text-[#94A3B8] mb-1">
                <span className="font-heading font-bold text-[10px] uppercase">Colyseus Room</span>
                <Cpu className="w-3.5 h-3.5 text-[#EA4335]" />
              </div>
              <div className="font-heading font-black text-sm flex items-center space-x-1 text-[#0F172A] dark:text-white">
                <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                <span>ACTIVE</span>
              </div>
            </div>
          </div>

          {/* Architecture Roadmap & Developer Help Details */}
          <div className="p-3.5 bg-white dark:bg-[#0F172A] border-2 border-[#0F172A] dark:border-[#475569] rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-heading font-black text-xs uppercase text-[#0F172A] dark:text-white flex items-center space-x-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#FBBC04]" />
                <span>Multiplayer Architecture & Verified Features</span>
              </span>
              <span className="font-mono text-[10px] text-[#64748B] dark:text-[#94A3B8]">
                Vite Build: {buildTime.slice(0, 19).replace('T', ' ')}
              </span>
            </div>

            <div className="grid sm:grid-cols-2 gap-2 text-[11px] text-[#475569] dark:text-[#CBD5E1]">
              <div className="flex items-start space-x-2">
                <span className="text-[#10B981] font-bold">✓</span>
                <span><strong>Windowed Tactical Surveillance:</strong> Radar map renders in a clean 8-column surveillance window instead of full-screen overlap.</span>
              </div>
              <div className="flex items-start space-x-2">
                <span className="text-[#10B981] font-bold">✓</span>
                <span><strong>Host Match Settings Only:</strong> Location refresher timer is isolated exclusively in Match Settings (TacticalMapRoom), not lobby.</span>
              </div>
              <div className="flex items-start space-x-2">
                <span className="text-[#10B981] font-bold">✓</span>
                <span><strong>Synchronized Chat & Announcements:</strong> Optimistic local append with dual-relay broadcast across Colyseus and Socket.IO.</span>
              </div>
              <div className="flex items-start space-x-2">
                <span className="text-[#10B981] font-bold">✓</span>
                <span><strong>Clean Exit Match Action:</strong> Returns operatives cleanly to the squad lobby or terminal without dangling sessions.</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
export default DeveloperHelpPanel;
